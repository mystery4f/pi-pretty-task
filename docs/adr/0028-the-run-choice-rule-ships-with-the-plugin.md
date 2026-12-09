# 0028 — 起命令前的三选一随插件一起装好

## 状态

已接受（2026-11-28）

## 背景

后台模式的全部收益，是「起完就走」。实测里它没发生：最近 10 天 68 个会话、480 次 `pretty_task_bg_run`，只有 19 次带 `wait: true`（4.0%）；而 `pretty_task_bg_wait` 被调 256 次，其中 161 次的上一个工具调用就是本会话刚起的 `bg_run`——33.5% 的 run 后面都跟着一个本可以在那次 run 里等掉的 `bg_wait`。ADR-0025 / ADR-0027 造出来的阻塞通道基本没人走，多出来的却是一个来回。

成因不在机制，在选择：`wait` 参数描述只讲参数干什么，`runDescription` 只讲什么时候该用后台，没有任何一处讲**什么时候该等**。模型因此默认「起后台、再等」，把一次调用能换来的结果拆成两次。

写进配置文件也行不通：这份规则得跟着插件走，用户装完就该生效，不该由人抄进某台机器的 AGENTS.md。

## 决策

### 四格

每次起命令之前先归一次类，只有四种结局，各自对应一个工具形态：

- **会自己结束 + 结果就是下一步的前提 + 预计 ≤600 秒 + 此刻没有别的活可干**：四条全中才 `pretty_task_bg_run` 带 `wait: true`，并且必须带 `waitSeconds`（预计秒数 + 60，上限 600）。没有 `waitSeconds` 的阻塞等待没有边界，调用方的耐心只剩 Esc——而 `waitSeconds` 到点只结束等待、不动任务，是最便宜的一条退路（ADR-0027）。
- **会自己结束，但结果现在不用，或预计超过 600 秒，或估不出时长，或手上有别的活可以先干**：真后台，不带 `wait`。最后一支是这条规则的重点：等的收益是省一个来回，代价是把这一轮钉死在这个命令上；只要还有别的活能在它跑着的时候干，钉死就是净亏。先干那件活，结果回头用 `pretty_task_bg_logs` / `pretty_task_bg_grep` / 对更早起任务的 `pretty_task_bg_wait` 取——这一格是 `bg_wait` 唯一合法的用法，等的是更早起的任务，不是刚起的；且 `bg_wait` 等到任务结束（`waited: true`）时同样通过 `blockedTail`（200 行 / 16 KiB）一并带回输出尾部，无需再多花一轮调 `bg_logs`。
- **几秒内结束**：普通 `bash`。给一次 `ls` 造一条 Task 记录是纯开销，返回的 task id 还得再查一次。
- **永不结束**（dev server、watcher、`tail -f`）：起一次后台，之后用 `pretty_task_bg_logs follow` 看增量。绝不把 `tail -f` 当任务起——任务自己不会结束，等它等于把一次调用挂在永不到来的事件上。

外加一条否定：**不对上一次调用刚起的任务再 `bg_wait`**。要结果就在那次 run 里等；那一格要么是「必须等」，要么根本不该现在要结果。

### 落点：`promptGuidelines`，不是配置文件

规则以编译期常量写进两个工具的 `ToolDefinition.promptGuidelines`（`pretty_task_bg_run` 五段、`pretty_task_bg_wait` 一段），pi 把它们拼进系统提示词的 Guidelines 段（`buildRules(selectedTools, toolGuidelines, promptGuidelines)`）。装好插件，规则就在每一次请求里，不需要任何配置。

选这条接缝是因为它是 pi 的既有接口，也因为缓存：

- 常量的成本只付第一轮。本项目改动前三个会话的实测命中率是 93.9% / 95.6% / 98.2%，第一轮永远是 miss（61–66k input），之后 48 / 237 / 1603 轮里只有 1 / 9 / 17 轮 miss。
- 随轮次变化的文字（当前时间、任务计数、任务列表）会让**每一轮**都 miss，所以 guideline 文本里禁止出现这些。单测把这一点钉住：文本里不许有 ISO 日期、`bg-` 开头的 id、`N tasks/runs/running` 这类计数。
- `before_agent_start` 里改 `promptGuidelines` / `sections`，pi 只把变化的部分补成一条 system 消息，已缓存前缀仍然有效；更激进的做法（返回 `systemPrompt` / `forceSystemPrompt`）是整段替换，必然 miss，不用。

工具描述只写机制，不重复规则（修订见文末）：`runDescription` 讲这个工具做什么、`wait` / `after` / `waitSeconds` 各管什么，模板名部分照旧受 `TEMPLATE_BUDGET = 300` 约束，整条描述连同最坏情况的模板列表钉在 800 字符以内（单测）。

### 运行时提示

`bg_wait` 命中「本会话上一条 `bg_run` 刚起、且那次没带 `wait`」这条任务时，在结果末尾追加一行「下次把等待放进那次 run」。只在检测到该模式时出现，事后不再重复——它是一次纠偏，不是每轮都会重付的提示词。

## 判据

证据来自会话记录和仓库里的脚本，不来自印象。`scripts/wait-stats.mjs` 复现两个数：

- `wait: true` 占 run 的比例；
- run → wait 相邻率：同一会话工具调用序列里，`bg_wait` 的上一个调用是**未带 `wait: true` 的** `bg_run` 的次数，占 run 的比例；若上一条是带 `wait: true` 的 `bg_run`（因 `waitSeconds` 到点后继续等），单独计入 `deadlineContinues`，不算违规。

同一脚本顺带按轮打印 `cacheRead / (input + cacheRead)`，用来确认注入没有把缓存打穿：规则的文字是常量，所以只有每个会话的第一轮应当 miss。

基线（10 天窗口，脚本默认参数，改动前的会话）与改动后的探针批次（六条固定 prompt，`group/deepseek-flash`，`--since 2026-11-28T07:41:30Z`）：

| 指标 | 改动前 | 改动后（六条探针） |
|---|---|---|
| 会话数 | 68 | 6 |
| `bg_run` | 480 | 3 |
| `wait: true` | 19（4.0%） | 0（0.0%） |
| `waitSeconds` | 2 | 0 |
| `bg_wait` | 256 | 0 |
| run → wait 相邻 | 161（33.5% of runs，62.9% of waits） | 0（0.0%） |
| 逐轮缓存命中 | 会话内第二轮起 99% 上下 | 第二轮起 99.0–99.7%，只有每会话第一轮 miss |

探针批次的 `wait: true` 为 0 是这批 prompt 的正确结果，不是规则失灵：六条 prompt 里没有一条落在「结果正是下一步的前提 + 手头没别的活」这一格上——会自己结束又在几秒内的那条归 `bash`（第 1、4、5 条），要并行或估不出时长的归真后台（第 2、3、6 条）。判据要看的是相邻率与缓存两行：相邻率从 33.5% 掉到 0，缓存没有出现挨轮 miss。

复现方式：`node scripts/wait-stats.mjs`（默认 10 天），或 `--since <ISO>` / `--session <子串>` 只统计某一批会话。

## 不变的东西

- ADR-0025 / ADR-0027 的机制不动：四种等待结束方式、`waitSeconds` 只结束等待、`ctrl+shift+b` 放走调用，全部照旧。
- 默认值：不写 `waitSeconds` 的 `wait: true` 曾无上限，2026-12-10 由 [ADR-0045](0045-a-blocking-run-has-a-default-bound.md) 改为缺省 120 秒。这条 ADR 只规定「何时该选它」。
- 规则不写进任何 AGENTS.md：它属于插件，不属于某一台机器的配置。

## 修订 2026-11-30：描述消融，规则只留一份

原决定让四条件在三个地方各写一遍：guideline、`runDescription` base 句、`wait` 参数描述，外加 `bg_wait` 描述末句复述那条否定。三份没有让规则更可见——guideline 与描述都在每一轮的前缀里——只给了措辞漂移的余地：改一处要记得改三处，而单测只钉 guideline 那一份。

消融后描述只剩机制：`runDescription` 讲「带 `wait` 在命令结束时作答并带回输出尾部、退出码与终止原因」，`wait` 参数只留作答时机、Esc、`timeoutSeconds`、`ctrl+shift+b`、不能与 `after` 合用，`bg_wait` 描述不再复述否定条。实测长度：`bg_run` 629 → 430，`bg_wait` 483 → 331，`wait` 参数描述 878 → 669；描述上限随之从 900 收到 800。

单测反向钉住这一点：描述与参数描述都不得再含 `600 seconds`。要改规则，改 `RUN_CHOICE_GUIDELINES` / `WAIT_CHOICE_GUIDELINES` 一处即可。

判据沿用下表，消融后的数要等下一批会话；此前 ADR 落地后（`--since 2026-11-28T07:41:30Z`，40 个会话、196 次 run）的三个数是：`wait: true` 占 run 59.7%，run → wait 相邻 8.2%，逐轮缓存 97% 上下。相邻率没有归零，剩余 16 次逐条核过（`.tmp/` 里的草稿脚本按 run 的答复分类）：全部是**不带 `wait` 起任务、紧跟一个 `bg_wait`**，没有一次是 `waitSeconds` 到点后的续等，也不是 ADR-0027 的前台改道路径。14 次集中在两个项目的流水线场景（antvpn 8 次、ant-reverse 3 次，命令是构建、测试套件、打包、push），timeout 取 180–600 秒，形状是「起一条长命令、马上等它」——正是这条规则要消掉的那一格。这是规则遵从度的余量，不是措辞重复能补的：描述里那三份重复在场时同样发生了这 16 次。

## 修订 2026-11-30：并行启动与路由各加一条 guideline（issue #55）

`RUN_CHOICE_GUIDELINES` 原有五条都假设「一次调用怎么选」，缺一条关于「同一轮里几条命令怎么排」的规则：互不冲突的两条命令被串行拉起，用户得停下来纠正。现在补两条，仍放在这一处常量里，理由与本 ADR 原文一致——guideline 进缓存前缀，只付第一轮；描述不得复述。

- 第 1 条：互不冲突就同一轮一起起，只有写同一输出目录、端口或锁时才串行。判据只看冲突面，不看命令长短。
- 第 2 条：越过调用寿命的活儿归 `pretty_task_bg_run`，按计划唤醒 agent 归 `pretty_task_loop_create`，前后依赖用 `after`，一个任务只留一个唤醒通道。

同一批候选里没进常量的两条，以及理由：`bg_run` 收 bash 方言属于工具机制，写在 `shell` 参数描述里，读参数的人才会照做；「长 git push 用 `bg_run`」只是「活过调用」的一个实例，单独立条会让人以为只有 git 该这样。issue #55 里最低优先级的第三条（自己杀掉的任务报 `killed`，一句话说清原因继续）也留在运行时：终止原因已经出现在 `bg_kill` 与 `bg_logs` 的答复里，再加一条常量等于让模型读两遍同一句。

代价是前缀长了约 500 字符，只付一次；单测 `test/unit/wait-guidance.test.ts` 的逐字断言同步更新，仍是唯一的一份。

## 修订 2026-12-01：落点改为注入的系统提示词节

`promptGuidelines` 的平铺形状装不下这份规范，`RUN_CHOICE_GUIDELINES` / `WAIT_CHOICE_GUIDELINES` 与它们的 `promptGuidelines` 已整体删除，规则改由 `USAGE_SPEC` 以 `<pretty-task>` 节注入（见 ADR-0032）。本 ADR 的判据、四格分类与 `WAIT_AFTER_RUN_NUDGE` 继续有效；上文凡是「改这一处常量即可」的说法，现在指向 `src/prompt/usage-spec.ts`。

## 修订 2026-12-01：消融沿到 loop 工具（issue #57）

同一遍消融此前只做过 process 工具，loop 四个工具从未过一遍。现在按同一条判据（一句规则只有一个家）收完，并留下两件可以复核的东西。

- `scripts/tool-text.mjs` 量的是 **pi 实际注册的构建产物**，不是源码里的字面量：正则数 `description` 会把插值算成文本，量不出「一句话从描述搬到参数」的差别。输出每个工具一行 `desc / param-text / schema / total`，末尾给出 schema 与注入规范之和。
- 实测：工具文本 16,204 → 13,053 字符（其中 `loop_create` 1,101 → 560、`loop_update` 1,375 → 332、`loop_list` 529 → 238、`loop_fire` 465 → 335；`bg_run` 的 `command` 与 `shell` 各写一遍的 shell 方言段、`wait` 与 `waitSeconds` 的重复段、`template` 与 `command` 各写一遍的优先级、`bg_grep` 描述与 `pattern` 各写一遍的大小写规则，各收成一处）。加注入规范 2,436 字符，首个请求前的开销 18,640 → 15,489。
- `test/unit/tool-text.test.ts` 钉两条：同一句（≥40 字符）不得同时出现在工具描述与该工具的某个参数描述里；schema 与注入规范之和 ≤ 15,600 字符。上限不宽松是故意的——下一句要加，得先删掉一句旧的。

参数各自的取值域不动：`schedule` 的格式示例、`template` 的配置优先级与加载快照、`notifyExitCodes` 的信号语义，删了就变成「模型猜参数」。
## 修订 2026-12-05：把 9eaba92 删掉的四格正半句补回

`9eaba92`（2026-12-03，`fix(prompt): stop waiting again for a task that will wake the session itself`）为腾字符，删掉了本条的正半句 `- Leave wait off unless that result is the next step and the command ends by itself inside the seconds you are willing to spend.`，同时去掉 `Prefer not to wait.` 前缀，只留下无条件的 `a start that waits in the same call buys nothing`。后果是同一份 `USAGE_SPEC` 里两句话打架：`pretty_task_bg_run — start` 说「等就是白等」，`pretty_task_bg_wait` 说「这一轮刚起的任务要在那次 run 里等」。2026-12-05 用 `node scripts/wait-stats.mjs --days 3` 实测：7 个会话、15 次 `bg_run`、4 次 `wait: true`（26.7%），4 次 `bg_wait` 里 3 次的上一条就是本会话刚起的 run（占 run 20%、占 wait 75%）——正是四格规则要消掉的那一格。

现在把这条改回带条件的四条：`wait: true` 仅当命令会自己结束、结果就是下一步的前提、预计 600 秒内结束、这一轮没有别的活可干，并且同时带 `waitSeconds`（预计秒数 + 60；1–600 的范围由参数描述负责，不在规范里复述）。有别的活时仍旧先起后台、回头再读。为守住 15,700 的上限，删掉 `pretty_task_bg_logs` 下的 `- Only what arrived since your last read: one follow.`：`follow` 参数描述已经写明同一件事，按 ADR-0032「一句规则只有一个家」，它不该留在规范里。

字符实测（`npm run build && node scripts/tool-text.mjs`，2026-12-05）：工具文本 13,158 不变，注入规范 2,499 → 2,529，首轮开销 15,657 → 15,687，距 15,700 还剩 13。`test/unit/tool-text.test.ts` 的注释、测试标题与 `17,966` 的钉值随之更新。

四格的遵从度仍按本 ADR 的判据验收：需要本 ADR 里那套六条固定 prompt 的探针批次（会花模型调用）；2026-12-05 只做了上面 3 天窗口的基线测量，未跑探针。
