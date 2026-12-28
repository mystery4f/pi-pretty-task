---
type: synthesis
title: pi-pretty-task 文档索引
created: 2026-11-13
updated: 2026-12-28
---

# pi-pretty-task 文档索引

本页是 pi-pretty-task 全部设计文档的入口。仓库里的 markdown 是**事实来源**（随代码同版本演进），本页只负责指路与标注状态，不复制内容——复制出来的第二份必然漂移。

## 设计文档

| 文档 | 讲什么 | 状态 |
|---|---|---|
| [AGENTS.md](../../AGENTS.md) | 项目规则、产品模型、目录约定、验收标准 | 已定 |
| [GLOSSARY.md](../../GLOSSARY.md) | 术语：Task（四种 kind：process / prompt-loop / cmd-loop / chain）/ Iteration / Fire / Step / Panel | 已定 |
| [scope-v1.md](../../docs/scope-v1.md) | v0.1 范围：做 / 不做 / 延后（含复杂度与风险） | 已定，随实现更新：2026-11-30 把 cmd loop（ADR-0017/0018）、`overlap: skip`、`.pi/tasks/` 保留期清理（ADR-0029 `retentionDays`）三项从延后表搬进已实现段 |
| [panel-narrow-detail.md](../../docs/panel-narrow-detail.md) | 窄 pane / 矮 pane 下的面板：高度预算、字段与窗口分账、宽度两档与长值折行、子行状态前置 | 已定，随实现更新 |
| [configuration.md](../../docs/configuration.md) | 配置面：十项配置（四层优先级：`env` > `project` > `agent` > `default`、冻结的十个 `PI_PRETTY_TASK_*` 键与两层 `pretty-task.json` 的 `settings.*`）、启动即校验、面板 `s` 配置视图与热生效边界、两类终止原因、命令模板 | 已定，随实现更新 |
| [previews.md](../../docs/previews.md) | README 十一张图怎么来：`scripts/preview/` 驱动真实面板与真实卡片渲染器抓帧、ANSI→HTML→截图→GIF，`--only` 单张重跑、踩坑 | 已定，随面板更新 |

## 决策记录（ADR）

| ADR | 采纳的选项 |
|---|---|
| [0001 Loop 唤醒 LLM，不执行 shell](../../docs/adr/0001-loop-wakes-llm-not-shell.md) | Loop 是唤醒器，执行内容由 agent 决定 |
| [0002 Iteration 记录该轮全部工具调用](../../docs/adr/0002-iteration-records-all-tool-calls.md) | 全记，列表只突出命令类 |
| [0003 面板用状态栏 + 浮层](../../docs/adr/0003-panel-not-persistent-widget.md) | 不做常驻 widget |
| [0004 参考上游行为，重写代码结构](../../docs/adr/0004-reference-not-fork.md) | 不 fork，抄经验不抄类 |
| [0005 Task 是 process 与 loop 的上位概念](../../docs/adr/0005-task-is-the-supertype.md) | 一种 Task、多个 kind、一张面板表；Iteration、Fire、Step 都是子记录 |
| [0006 调度吃间隔简写与五段 cron](../../docs/adr/0006-cron-alongside-intervals.md) | 两种语法共用一个 `nextFire(after)`；六段拒绝 |
| [0007 Iteration 历史上限与重启修复](../../docs/adr/0007-iteration-history-cap-and-restart-repair.md) | 各留最近 N 条并计数；重启把未完成的标 interrupted |
| [0008 命令用哪个 shell、输出按什么编码读](../../docs/adr/0008-shell-choice-and-output-decoding.md) | 环境变量定默认 + `pretty_task_bg_run.shell` 覆盖；读取层 UTF-8 → Windows GB18030 回退 |
| [0009 唤醒等 agent 空闲，Iteration 绑定它唤醒的那一轮](../../docs/adr/0009-wakes-wait-for-idle-and-bind-their-turn.md) | 自建待发队列、只在空闲时投递；open 待定、投递后 bind；pump 单飞 |
| [0010 Task 的更新时间要落盘](../../docs/adr/0010-task-recency-is-persisted.md) | `updatedAt` 落盘、按它排序；由状态/触发推动，输出增长不算 |
| [0011 id 自带你是什么](../../docs/adr/0011-ids-carry-their-kind.md) | `bg-`/`lp-`/`lc-`/`ch-` 前缀，模型与人看 id 就知道种类 |
| [0012 面板三页、只列根、一条链一行](../../docs/adr/0012-panel-tabs-and-roots.md) | `1/2/3` 切页、只列根、链整条一行、触发与步骤不单独占行 |
| [0013 链是第四种 kind，持有一条队列](../../docs/adr/0013-chain-is-a-task-kind-holding-a-queue.md) | `kind: "chain"`、`steps` 存 id + 游标、一次一步、只排 process |
| [0014 子记录是记录，不是行](../../docs/adr/0014-children-are-records-not-rows.md) | 触发与步骤是普通 Task、不占列表行、可被 `bg_*` 直接查；计数含子记录；`k` 级联 |
| [0015 循环行内嵌触发的紧凑条带](../../docs/adr/0015-loop-row-carries-a-fire-strip.md) | 最近 3 次触发 `#43✓ #44✓ #45✗`、旧在左、窄了从左侧丢；回车展开全部 |
| [0016 子任务的 id 不携带父与序号](../../docs/adr/0016-child-ids-stay-opaque.md) | 触发与步骤都用 `bg-` + 随机；父与序号是字段；别名写 `name#seq (id)` |
| [0017 重叠跳过、失败退避，不排队](../../docs/adr/0017-overlap-skips-and-failures-back-off.md) | 重叠的触发记 `skipped` 不排队；失败翻倍封顶一小时、成功归位；两个计数落盘 |
| [0018 订阅型 cmd loop：第三种结局与最小触发间隔](../../docs/adr/0018-signal-outcome-and-minimum-fire-gap.md) | 退出码三分为 `signalled`（不退避、不动档期）+ `failed`（照旧退避）；`signalRaised` 闩做边沿去抖；`advanceSchedule` 设 30s 最小间隔，cron 与 resume 补发都受约束；不新开 kind |
| [0019 面板按 pane 的尺寸规划 body](../../docs/adr/0019-panel-plans-against-its-pane.md) | `panelHeightBudget` 复刻 pi overlay 的裁剪算式、每帧从 `tui.terminal.rows` 重算；`detailRows` 窗口优先、字段整块丢并提示；宽度两档、长值折行；子行状态前置；`listWindow` 让分页行也占预算 |
| [0020 前台命令改道成任务](../../docs/adr/0020-foreground-command-detaches-to-a-task.md) | 默认关闭；打开后用同名 `registerTool` 覆盖内置 `bash`（`powershell` 自 0022 起只注册、不改道）并接管 `!` 命令自己 spawn；快捷键 `ctrl+shift+b` 或 `PI_PRETTY_TASK_FOREGROUND_TIMEOUT` 到点即不再等待，进程不重启、落成 `origin: "foreground"` 的 Process task，计入任务上限；外来工具（MCP 等）明确不做 |
| [0021 通知用 steer，唤醒用 followUp](../../docs/adr/0021-task-notice-steers.md) | 实测 `bg-kqtt9` 的通知在「轮末投递」与「用户输入」之间被吞（同会话另外两条正常）；规则按「报告还是派活」分：`notifyTaskFinished` 与 `notifyLoopSignal` 都改 `deliverAs: "steer"`，只有携带 prompt 的 Loop 唤醒保持 `followUp` |
| [0022 默认用 bash，bash.exe 跟着用户的 git 找](../../docs/adr/0022-bash-by-default-and-where-git-lives.md) | 两平台默认都改为 bash；Windows 的 `bash.exe` 依次问 Git Bash 启动环境（`EXEPATH`/`$SHELL`）、`where git` 旁边的 `bin\bash.exe`、注册表 `InstallPath`、常规安装目录、PATH，只用 `bin\bash.exe`；找不到仍报错不兜底；`powershell` 工具改跑 pi 自带操作、不再借策略 shell |
| [0023 发布走 OIDC，不留长期 token](../../docs/adr/0023-publish-through-oidc-not-a-token.md) | v1.0.8 发布先 404 再 403（`bypass 2fa` 被拒）；npm 自 2026-08 收账户变更、2027-01 收直接 `publish` 的绕 2FA token，2026-09-03 后新建的 trusted publisher 默认只给 staged；改为 `id-token: write` + Node 24（npm ≥ 11.5.1）+ 去掉 `NODE_AUTH_TOKEN`，删仓库 secret，npm 侧按 repo/workflow 名配 trusted publisher 并勾选允许直接 publish |
| [0024 Loop 的提示词落盘，路径由 id 派生](../../docs/adr/0024-loop-prompt-lands-on-disk.md) | 提示词从记录里的冻结字符串改为 `.pi/tasks/<session>/<loop-id>.prompt.md`：地址只由 loop id 派生、任何工具都不收路径参数（AI 侧没有路径权力）、插件只在创建、显式改写与重建三处写、每发读一次、读失败重建后照常触发；记录上的 `prompt` 降为 seed 兼重建源 |
| [0025 阻塞式 run 在调用里等任务结束](../../docs/adr/0025-blocking-run-waits-inside-the-call.md) | `wait: true` 仍是一条真 process task（第一毫秒起有记录、进面板、计入 `maxRunningTasks`），所以等待是 `session.waiters` 上多一个监听者，不复制 `foreground.ts` 的 `runs`；Esc 只结束等待、`timeoutSeconds` 照旧杀整棵树；只在结束时给一次回答（不流 `onUpdate`）；`after` + `wait` 直接拒；`ctrl+shift+b` 移出覆盖开关，按「前台 + 阻塞」合计数、恰好一条才动手 |
| [0026 改道之后的一分钟里拒绝再起前台命令](../../docs/adr/0026-a-detach-closes-the-door-for-a-minute.md) | 模型只读得到三条通道：卡片 `appendEntry` 读不到、回执 `detachedNotice` 当次就读到、`sendNotice` 要开一轮；所以提醒用「拒绝」承载——改道后 60 s 内 `wait: true` 与前臺命令直接被拒、拒绝文案即提醒，回执末尾也加一句；任务记录补 `detached: { trigger, heldSeconds }`，补上 14 条只有 `origin` 的记录 |
| [0027 `waitSeconds` 给阻塞调用一个自己的期限](../../docs/adr/0027-waitseconds-bounds-the-blocking-call.md) | 新参数叫 `waitSeconds` 而不是 `timeoutSeconds`（后者在 `bg_run` 上是杀树）；缺省曾无上限（2026-12-10 由 [0045](../../docs/adr/0045-a-blocking-run-has-a-default-bound.md) 改为 120 秒）；到点复用 `WaitStop` 的 `deadline`，不给 `trigger` 加第四项；三条回执三句话、`stop` 为 `ended`/`aborted`/`deadline`/`released`；上限复用 `MAX_WAIT_SECONDS`（600）；只走 `holdTurn` 已有的 `timeoutMs` 接缝 |
| [0028 起命令前的三选一随插件一起装好](../../docs/adr/0028-the-run-choice-rule-ships-with-the-plugin.md) | 实测 4.0% 的 run 带 `wait: true`、33.5% 的 run 后面跟着本可在 run 里等掉的 `bg_wait`；四格（`wait` + `waitSeconds` / 真后台 / `bash` / 起一次 + `follow`）写成编译期常量进 `promptGuidelines`，不写 AGENTS.md；只在常量上注入以保缓存，`bg_wait` 命中上一次 run 时追加一行纠偏；判据是 `scripts/wait-stats.mjs` 的 `wait: true` 占比与 run→wait 相邻率 |
| [0029 配置落入 `pretty-task.json` 与面板配置视图，环境变量冻结为最高覆盖层](../../docs/adr/0029-settings-in-config-files-and-panel.md) | 复用项目与全局两层 `pretty-task.json`，顶层并列 `"settings"` 与 `"templates"`（十个字段一一对应冻结的十个 `PI_PRETTY_TASK_*` 环境变量，未来不再新增环境变量）；按 `env` > `project` > `agent` > `default` 四层合成，`(*Shell, *ShellPath)` 同层成对、跨层整组覆盖；`readSettings()` 对坏 JSON / 坏 `"settings"` 严格抛错阻断；`/tasks` 面板按 `s` 进 `mode = "settings"`，支持切换 `project`/`agent` 作用域、显示来源标记、经 `writeAtomic` 无损保留 `"templates"`，六项热更新即时生效、`adoptForeground` 与 `retentionDays` 标注 `requires /reload`。2026-11-30 两段修订：模板每次调用重读（描述保持加载快照，`TemplateResolver`）；面板能看模板、存模板、删模板（设置页列模板 + `d` 删、详情页 `S` 存，新写入器 `writeTemplateFile` 镜像 `writeSettingsFile`，同名拒绝、不存 cwd） |
| [0030 `pretty_task_bg_wait` 支持多任务 `ids` 与 `mode: "all" \| "any"`](../../docs/adr/0030-wait-accepts-multiple-task-ids.md) | `pretty_task_bg_wait` 只接受 `ids`（1–20 个）（同日修订移除单数 `id`，残留 `id` 显式拒绝）及 `mode: "all" \| "any"`（默认 `"all"`），共用同一 `timeoutSeconds` 截止窗口；基于 `holdTurn` 与 `session.waiters` 实现并在 `any` 触发或 Esc 中断时立即释放其余全部监听器；多任务完成态按已完成任务数均分 16 KiB 输出尾部预算，遇 Chain id 整次拒绝并指路当前步骤 |
| [0031 触发源从约定目录自动发现，并把它的接口作为公开 API 冻结](../../docs/adr/0031-trigger-sources-are-discovered-and-public.md) | 公开面只开子路径 `pi-pretty-task/sources`（`exports` → `dist`），仅导出 `TriggerSource` / `TriggerSignal` / `pollSource`，内部类型一律不出；接口两个方法 `watch(emit)` / `stop()` 加自足的三标量 `TriggerSignal{loopId,key,at}`，三条冻结契约（签名只加可选成员、同事件同 key、`stop()` 幂等且其后 emit 忽略）；自动发现走两层约定目录（`$PI_CODING_AGENT_DIR/pretty-task/sources/` 与 `<project>/.pi/pretty-task/sources/`，`*.mjs`，`export default` 对象或 `(ctx)=>TriggerSource` 工厂，`ctx` 只给 `now/log/notify`），同 id 用户级优先并通知被跳过者，单文件失败只禁用自己；触发走 `arm()` 改 `nextFireAt` 后调既有 `pump()`，先落盘 `lastSignalKey` 再改时间（部分被 [0056](../../docs/adr/0056-wake-sources-are-zero-import-factories.md) 取代，2026-12-27：公开子路径、Trigger 类型、loopId 与 lastSignalKey 取消） |
| [0032 使用规范作为一个系统提示词节注入](../../docs/adr/0032-usage-spec-is-a-system-prompt-section.md) | 工具文字分三层：工具描述只写这个工具干什么（模型挑工具的依据），参数描述写该参数这次的语义与取值（模板名在注册时生成进 `template` 描述，受 300 字符预算约束），跨调用跨工具的规则统一进 `USAGE_SPEC`；落点从 `promptGuidelines` 换成 `before_agent_start` 里往 `systemPromptOptions.sections` 写一个 `<pretty-task>` 节（pi 对 sections 做 diff，只补一条 system 消息，缓存前缀不重付），只在 `selectedTools` 含本插件工具时注入；`RUN_CHOICE_GUIDELINES` / `WAIT_CHOICE_GUIDELINES` 整块删除；规范按工具分块、别的工具名只以否定句出现、跨工具只剩「一个任务只挂一个唤醒通道」；仓库 `AGENTS.md` 留同一份原文作审阅副本，单测比对两处文本 |
| [0033 prompt loop 的可选守卫：fire 前查一个路径](../../docs/adr/0033-guard-gates-a-prompt-loop-fire.md) | 闸是 prompt loop 记录上可选 `guard: { path }`，不是新工具也不是新 kind（参数挂在 `loop_create`/`loop_update` 上，不占 `USAGE_SPEC` 预算）；形状只有「路径必须存在」且不存 `type`（沿用 ADR-0018「形状由存在的键推出」），相对路径创建时落绝对路径；在 `pumpOnce` 的 prompt 分支、`fires += 1` 之前评估，被拒的一发不产生 Fire/Iteration、不推进 `fires`，另记 `consecutiveRefusals` 与 `lastGuardRefusal`（下次通过即清空），档期照常推进但不进 `noteFailure`；fail closed（ENOENT/EACCES/ENOTDIR 一律拒绝）；拒绝永不唤醒模型，只落记录与面板（`loop_list` 的 guard/refused 两行、行上 `⏸ guard`、详情页 Guard/Refused/Guard says、`f` 过滤环多一档 `guard`）；`loop_update` 的 `guard` 收 `{path}` 或 `"off"` 并清连击。命令型闸另开一票 |
| [0034 子进程默认带 PYTHONUNBUFFERED=1](../../docs/adr/0034-child-processes-get-pythonunbuffered.md) | supervisor spawn 时注入 `PYTHONUNBUFFERED=1`，优先级「默认值 < 继承环境 < 调用者 `env`」（空串可清空），因为 Python 把非终端 stdout 块缓冲，运行中的任务日志恒为 0 B（实测 `python probe.py` 结束才写 261 B，`python -u` 第 9.9 秒已 171 B）；不做命令文本启发式（`python3.x`/venv/`uv run`/`poetry run` 永远漏），不新增配置开关 |
| [0035 命令型闸：退出码决定这一发要不要唤醒](../../docs/adr/0035-a-guard-command-gates-a-prompt-loop-fire.md) | `guard` 扩成 `{path}` 或 `{command, notifyExitCodes, timeoutSeconds?}` 二选一，形状由出现的键判别、不存 `type`（沿用 ADR-0018），同给两键、空串、`notifyExitCodes` 缺省或含 0 一律创建即拒（exit 0 语义是「没事可做」，列进会每发都唤醒）；命令在该会话的任务目录（`.pi/tasks/<session>`）里跑，默认 10 秒、`timeoutSeconds` 可覆盖到 600，超时即拒绝并 `stop()` 整棵树；输出写 `<id>.guard.log`（`outputs` 之外的运行期文件，不建任务记录、上限 64 KiB），通过时只把尾巴（20 行 / 2000 字符）以 `\n\nWhat the guard command printed before this fire:\n` 拼进唤醒文本，被拒时不进模型；拒绝原因仍只进记录与面板；`pumpOnce` 改成「先并发求所有到期 loop 的闸、再逐条应用」，避免一条慢命令拖住别的 loop；`LoopTasks` 收 `supervise` 接缝，测试注入假 supervisor，默认 `startProcess` |
| [0036 事件驱动的 loop 是第三个 Loop 子类：档期由信号写，监听按会话手动开，一台机器只有一个持有者](../../docs/adr/0036-a-trigger-source-is-armed-per-session.md) | `LoopBase.schedule` 必填且注释把「一个 pump、一套 pause/resume/complete、一个 fire 计数」定成不变量，事件 loop 硬塞进 `PromptLoopTask` 只能编假 cron 或放宽必填字段，故落成第三子类 `EventLoopTask extends Omit<LoopBase, "schedule">`（`kind: "event-loop"`、`trigger: {source, key?}`、`listening: boolean`、prompt/guard/refusals/iterations）；`PromptLedLoop` interface 抽两支共有的七项，各写一份早晚分叉；id 新开 `ev-`（ADR-0011），store 5 → 6（旧文件照读：缺 `lastSignalKey` 当从未收过事件，缺 `listening` 当没在听）；创建与监听各开独立工具 `pretty_task_loop_create_event` / `loop_listen` / `loop_unlisten`（`arm` 这个词不通，用户问过「arm 是什么」，已改名；不塞进 create 靠键判别、不挂 loop_update 的 `action`），工具数 11 → 14，三份草稿实测合计 17,976，故 `PROMPT_TEXT_LIMIT` 15,700 → 18,000；句柄与租约不进记录，记录里只留 `listening` 意图位，一张「会话 × source」watch 表按 source 分行、由同会话订阅者共享，`listen` 幂等、`unlisten` 引用计数，新 loop 订阅一个已有人听的 source 仍须自己 `listen`（由 `test/unit/loop-listen.test.ts` 的「keeps a second loop silent until it listens too」钉住）；租约 `$PI_CODING_AGENT_DIR/pretty-task/sources/<id>.lease` 存 `{sessionId, pid, heartbeatAt}`，pid 不在或心跳超 90 秒算陈旧可接管，续租挂已有 pump 定时器（`src/index.ts:675`）心跳 30 秒；同 sessionId 回来恢复监听但启动前积压一律跳过并报数；`fire` 对 event loop 开放（按当前 prompt 立刻唤醒一次，`lastSignalKey` 不动）；命中先落盘 `lastSignalKey` 再抬 `nextFireAt` 到 `max(now, lastFireAt + MIN_FIRE_GAP_MS)` 再 `pump()`，30 秒地板与 `maxFires` / `expiresAt` 照旧继承；另附「动作 × 子类」8 × 3 矩阵（含拒绝文案）、面板 25 处逐行判定、三份状态 × 三条路径恢复表、store 5 → 6 的读取兜法表（部分被 [0056](../../docs/adr/0056-wake-sources-are-zero-import-factories.md) 取代，2026-12-27：单机租约、lastSignalKey、trigger.key、忙时跳过取消） |
| [0037 两个快捷键变成配置项](../../docs/adr/0037-the-two-shortcut-keys-become-settings.md) | 两个键从写死变成 `"settings".tasksShortcut` / `releaseShortcut`：pi 的 KeyId 语法 + 四个键盘叫法别名（`option`→`alt`，`cmd`/`command`/`win`→`super`），规范化按 `ctrl`、`shift`、`alt`、`super` 排列；默认值按平台取值（linux / win32 / darwin 三行，今天相同），`ctrl+shift+b` 被 herdr-app 的 `global` 段吞掉与「非 Kitty 终端分不出 Shift」写进配置文档；不加环境变量（十个已冻结，`SETTING_ENV_BY_KEY` 改 `Partial`），加载时解析并自比冲突（pi 只比字面小写），两个键进 `RELOAD_REQUIRED_SETTING_KEYS`；一个 `Shortcuts` 值喂到注册、状态行、面板提示、工具描述与改道卡片，`TASKS_SHORTCUT_LABEL` 由 KeyId 生成（`Shift+↓`） |
| [0039 设置键是点分路径、页面分组、快捷键靠按键录制](../../docs/adr/0039-settings-are-dotted-paths-grouped-and-recorded-by-press.md) | `SettingKey` 从 `keyof SettingsFileLayer` 改成点分字符串（`shortcuts.tasks` / `shortcuts.release`），`SettingsFileLayer.shortcuts` 是嵌套对象，`layerValue` / `assignSettingValue` 读写叶子；旧扁平名不兼容，只在报错里给迁移方向（`RENAMED_SETTING_KEYS` 仅用于那句文本）；`settingGroups(platform)` 定义四组（PROCESS / NOTIFICATIONS & RETENTION / SHELL / SHORTCUTS），`settingKeysForPlatform` 是它展平的结果，所以组标题不进索引空间、`settingsIndex` 仍是「第几个键」，行在 KEY 列内缩进 2 格而四列宽度（26 / 22 / 10 / 18）不变；快捷键行按 Enter 进捕获态，原始序列交给 pi-tui `parseKey` 再经 `parseShortcutKey` 规范化，三种拒绝（pi 读不出、与另一键解析成同一按法、语法不合法）都留在捕获态，Esc 即取消（`escape` / `alt+q` 因此不能在面板里录），`isKittyProtocolActive()` 为假时提示 `/reload` 后用 `/hotkeys` 复核；`writeSettingsFile` 的点分补丁只替换叶子、保留兄弟，`"shortcuts"` 空了才整块删 |
| [0040 放走等待调用时可以带一句话：先说清投递，再放行](../../docs/adr/0040-release-carries-a-steering-message.md) | `shortcuts.release` 先在 `ctx.ui.editor` 写话再放走唯一一条在等调用；Esc 取消、空串只放走；streaming 先 `pi.sendUserMessage(..., { deliverAs: "steer" })` 并轮询 `ctx.hasPendingMessages()`（100ms/5ms）再 release，idle 的 `!` 命令先 release 再发；消息不写卡片、不改 `DetachedResult`。|
| [0041 每种 Task kind 一个模块：记录面归 tasks，页面面归面板](../../docs/adr/0041-task-kind-modules-own-their-answers.md) | 实测 `kind` 判别 131 处跨 25 文件（面板 62、store 9、tools 8），ADR-0036 为待做的 event-loop 手列 26 处即由此而来。记录面收进 `TaskKindRecord`（`src/tasks/base/kind.ts`：`decode` / `repair` / 可选 `settle`，实现分在 `src/tasks/process/kind.ts`、`src/tasks/loop/kind.ts`（两支共用一格）、`src/tasks/chain/kind.ts`），页面面收进 `TaskKindPage`（`src/ui/panel/kind.ts`）；`src/tasks/kinds.ts` 是唯一 import 全部 kind 的表，`Record<TaskKind, …>` 让「多一种 kind」变成编译错误而不是逐处清单；`parseTaskFile` 被 `retention.ts` 直接调用，所以表是默认值而非构造器注入；`repair(record, at)` 与 `settle(records, at)` 分两段，因为链的结束依赖它持有的步骤。代价明写：一种 kind 的知识分住 tasks 与 ui 两处 |
| [0042 配置归 `config`：文件只有一个写者，进程的东西回到进程模块](../../docs/adr/0042-config-owns-the-file-and-each-half-has-one-owner.md) | `src/tasks/base/settings.ts` 1210 行反向 import 了 `process/limits`、`shell`、`templates`，`pretty-task.json` 有两个解析器与两个写者。搬到 `src/config/settings.ts`（只留四层解析与 `"settings"` 半区），模板半区整体归 `src/tasks/process/templates.ts`，两半共用的文档层下沉 `src/tasks/base/config-document.ts`，面板词表回 `src/ui/panel/settings-view.ts`，进程上限常量回 `process/limits.ts`；层序写死 entry → ui → config → tasks → base |
| [0043 等待门：谁在等、怎么放人，只写一处](../../docs/adr/0043-the-wait-gate-owns-who-waits.md) | `ProcessTasks` 的八个等待协调方法里，`blocked`（阻塞运行）与 `waits`（`pretty_task_bg_wait`）各写了一遍「零个 nothing、多个 ambiguous、一个才放」与整秒取整。抽出 `src/tasks/process/wait-gate.ts` 的 `WaitGate<T>`（`add` 返回按身份匹配的摘除句柄、`count`、`secondsSince`、`releaseOne`）；`ProcessTasks` 保留两个门并把答案映射成 `BlockedRelease`（说 taskId）与 `WaitRelease`（说 ids），等待本身（`waitMany`/`holdTurn`/`awaitRun`）留在原处；`index.ts` 的四个直接调用留给候选四 |
| [0044 组合根只接线：放人策略搬出 `index.ts`](../../docs/adr/0044-the-composition-root-only-wires.md) | 评审列出的候选四在实测后只剩一块真策略：`RELEASE_MESSAGE_TITLE`、`STEER_WAIT_MS`、`STEER_POLL_MS`、`LetGoOutcome`、`LetGoOptions`、`sendSteer`、`letOneGo`（原 `src/index.ts:156-305`），搬进 `src/entry/release.ts`，输入是 `ForegroundRunner`、`ProcessTasks` 与三个回调，不碰 `ExtensionAPI`。通知块、唤醒投递、状态行、retry 计数留在根里，因为它们已经是 `createTerminalNotifications`／`wakes.flush`／`publishStatus`／`iterations.recordAttempt` 的接线 |
| [0045 阻塞等待有缺省上限，正在等的任务不重复唤醒](../../docs/adr/0045-a-blocking-run-has-a-default-bound.md) | `wait: true` 不写 `waitSeconds` 时原本无上限，注入文本又要求 `estimate + 60` 与四条前置条件；实测 4 天内 16 次「先起、隔一步再 `bg_wait`」，同期 `WAIT_AFTER_RUN_NUDGE` 出现 27 次仍不改。改为 `DEFAULT_HOLD_SECONDS = 120`（`parseHoldSeconds(undefined)` 返回 `120_000`），注入文本改成「结果就是下一步 → `wait: true`；还有别的活 → 不传 wait」两条分支；`ProcessTasks.finish` 在 `settleWaiters` 前记录 `awaited`，`onFinish` 据此跳过重复的 `task-finished` 通知 |
| [0046 重载把运行时交给留下来的那份代码](../../docs/adr/0046-reload-hands-a-runtime-to-the-load-that-stays.md) | 旧实例只是作废、不是被杀：store 照写，盘上同一个 id 出现两个结局。交接槽放 `globalThis` 按会话分格，`session_start` 在读取磁盘前认领；只交进程侧，`rebind` 只换「结束以后通知谁」；`src/` 指纹不同就放手、按重启处理；失效实例的通知进槽，由认领方代发 |
| [0047 设置页由一张 schema 表驱动：一行一项，输入即搜索](../../docs/adr/0047-the-settings-page-is-one-schema-table-and-typing-searches.md) | 文案、分组、循环行为原本散在四处，加一个键要改四处；五列表格在 100 列内只能放缩写。改为 `SETTING_SPECS` 一处说明全部（label/summary/control/values/group/platform），行 = 名称 + 生效值（来源用值的颜色表达、写在选中行说明里），样式照参考实现（药丸页签、整行搜索色带、说明紧贴选中行），页签是 `All` + 每组一页 + `Templates`，可打印字符一律进搜索；因此 `t`→`ctrl+t`、`d`→`alt+r`、`s`→`Esc`、`Space` 不再切换（ADR-0029 修订 2026-12-11） |
| [0048 渲染面分两层：调用扁平行，消息带框卡](../../docs/adr/0048-render-surfaces-calls-flat-messages-framed.md) | 一回合工具调用十几次、消息稀疏：调用行保持宿主灰带里的扁平行（`▣ verb  name · chip` + `  $ cmd` + `└ ● status  id · meta`），四张消息卡（完成/信号/唤醒/转入后台）共用 `cardComponent` 圆角框（左上主题、右上 `▣ pretty-task`、状态行、正文、hint）；模型可见文字不动，状态色只来自 `STATUS_COLOUR`；卡片宽 100 封顶，窄屏先丢品牌再截标题 |
| [0049 系统提示词被冻结时，把使用规范追加到冻结文本](../../docs/adr/0049-usage-spec-survives-a-frozen-prompt.md) | 其他扩展的 `before_agent_start` 先返回 `systemPrompt` 时，pi 把它冻结进 `forceSystemPrompt` 并忽略 `sections`，导致 `<pretty-task>` 只在 transcript、线路上 0 次；handler 照旧写 sections，再读冻结文本、按 pi 的格式追加 `<pretty-task>…</pretty-task>` 并返回 `systemPrompt`（空串只返回本节），无冻结者或本插件工具缺席时不返回；追加内容是编译期常量，缓存表现与冻结本身一致；不改用户 settings.json |
| [0050 面板高度与位置成为设置：高度即时重排，换位置自动重开](../../docs/adr/0050-panel-height-and-position-are-settings.md) | 列表页/设置页固定高度默认 20 行并可在设置页调整（`settings.panelHeight`，10–60），保存或还原后当前面板立即按新行数重排；面板位置可配置为编辑器槽位（默认）或浮层（`settings.panelPosition`），保存或还原后自动关闭并按新位置重开、保留设置页状态；两个键进新 `PANEL` 分组、无环境变量；修订 ADR-0003/0019/0029/0047 |
| [0051 摘要 widget 带边框，左键点击展开任务明细](../../docs/adr/0051-summary-widget-is-framed-and-clickable.md) | 摘要从字符串数组换成组件工厂 `(tui, theme) => SummaryWidget`：圆角框 `╭─ pretty-task ─…╮`（`borderAccent`，两侧一列边距，窄到 < 6 列退回纯文本）；折叠正文仍是 `statusLineText`；左键点击切换展开并 `requestRender`，状态存扩展实例闭包、重发不丢；展开先摘要行再按 `updatedAt` 新到旧列最多 8 条明细（复用面板的 kind/exit/badge/numbers 格式），超出写 `… N more · /tasks shows all`；不新增设置或环境变量；预览改调真实组件并重出 `preview-status.png` 与帧表 |
| [0052 释放弹窗支持 Ctrl+V 粘贴剪贴板文本](../../docs/adr/0052-release-editor-pastes-clipboard-text.md) | `ctx.ui.editor` 的 `ExtensionEditorComponent` 只认 bracketed paste，不处理 `app.clipboard.pasteImage`；弹窗期间注册临时 `ui.onTerminalInput`，匹配 `ctrl+v` / Windows `alt+v` 后同步读取剪贴板（termux-clipboard-get / pbpaste / powershell Get-Clipboard / wl-paste / xclip / xsel），返回 `\x1b[200~文本\x1b[201~` 交给内部 Editor；空剪贴板吞键，忽略 release/repeat，关闭时注销；不新增设置或环境变量 |
| [0053 任务 age 改用整秒/分钟/小时](../../docs/adr/0053-age-display-is-coarse.md) | 面板每秒重绘、widget 每秒重发，age 复用 `formatDuration` 时一分钟内带十分位、一小时内带秒，任务结束后数字每秒跳；新增 `formatAge` 向下取整（不满 1 分钟整秒 `12s`、不满 1 小时整分钟 `3m`、再往整小时 `1h`），仅替换 `panel/kinds.ts`、`panel/kinds/{process,loop,chain}.ts` 行右侧和 `render-parts.ts` 的 `updatedText`；`formatDuration`、运行时长、倒计时、通知与工具输出不变；widget 显示/点击行为不动，不新增设置或环境变量；预览帧与 PNG 重出 |
| [0054 刷新只做有变化的重绘：widget 去重与面板空闲降频](../../docs/adr/0054-refresh-only-when-content-changes.md) | 折叠 widget 只在 `statusLineText` 计数/状态或展开/清槽状态变化时调用 `setWidget`（空会话只清槽一次），展开明细仍每秒发布；面板保持 1 秒定时器但只有当前页存在 running 行（且不在设置页）时每秒 `refresh + paint`，全部已结束时每 5 秒一次；调度 pump 与 1 秒精度不变，不新增设置或环境变量 |
| [0055 浅色主题可读性：按底色选文字 token，结构线用 border](../../docs/adr/0055-light-theme-readable-ink.md) | 内置浅色主题 `dim` 对白底约 3.25:1、`muted` 对宿主染色底（`selectedBg` / `customMessageBg` / 工具行底色）仅约 3.9–4.0:1；规则是默认底上次要文字用 `muted`、染色底和选中行次级文字一律用 `text`，卡片标题用加粗 `text`、详情标题带用 `text` 配 `selectedBg`、非激活设置标签去掉底色，结构线用 `border`、完成态圆点用 `success`；不改宿主主题，不新增设置或环境变量 |
| [0056 唤醒源改成零 import 的 ctx 工厂：插件做去重、多会话不设锁、忙时挂起补发](../../docs/adr/0056-wake-sources-are-zero-import-factories.md) | 部分取代 ADR-0031（公开子路径 `pi-pretty-task/sources`、`TriggerSource` / `TriggerSignal` / `pollSource`、`loopId`）与 ADR-0036（单机租约与心跳、`lastSignalKey`、`trigger.key`、忙时跳过）。源是零 import 的 `.mjs` 工厂 `(ctx) => ({ id, watch(emit), stop() })`，`ctx` 给 `apiVersion/now/log/notify/poll/dir/state`；目录两层，同 id 内置 > 用户级 > 项目级，项目级源显式信任（路径+hash）；`emit({key, at})` 入口清洗（去控制字符/换行、限 128），每 loop 记录存最近 200 key 环去重；无 payload，唤醒文本 = loop prompt + `wake event: <source> · key <id>`（合并时 `keys k1, k2, k3 (+N more)`）；多会话不设锁各听各的、只留 presence（`process.kill(pid, 0)` 探活）；忙时挂起最近 5 个 key 加总数，结束后补一次（守 30 秒地板）；命令改 `/pretty-task-tasks` 并加 `/pretty-task-reload-sources`、`/pretty-task-trust-source`；随包技能 `skills/pretty-task-sources`；延后项 payload / params / AbortSignal / test-source / 冲突提示与事件总线 / 事件历史（部分被 [0057](../../docs/adr/0057-wake-sources-are-typescript-workspaces.md) 取代，2026-12-28：零 import 的 `.mjs` 契约改为可装依赖的 `.ts` 工作区，reload 自动补配置并安装依赖） |
| [0057 唤醒源改为 TypeScript 工作区：允许第三方依赖，reload 自动补配置并安装依赖](../../docs/adr/0057-wake-sources-are-typescript-workspaces.md) | 部分取代 ADR-0056（零 import 的 `.mjs` 源契约与不装第三方依赖的前提）：源扩展名 `.mjs` → `.ts`，Node 原生类型剥离加载（要求可擦除 TS 语法）；用户级 `<agentDir>/pretty-task/` 与项目级 `<project>/.pi/pretty-task/` 各配 `package.json` 与带 `//` 标记的生成 `tsconfig.json`（`paths` 把 `pi-pretty-task/wake-source` 映射到插件 `src/sources/contract.ts`），用户已有文件不覆盖、带标记 tsconfig 随插件路径刷新；`/pretty-task-reload-sources` 与 `/reload` / `session_start` 都检查配置并自动安装依赖，按 `dependencies/devDependencies/optionalDependencies` 排序哈希写 `node_modules/.pi-pretty-task-install-hash`，默认脚手架跳过、声明变化或包缺失才跑 `npm install --no-audit --no-fund`（Windows 走 ComSpec，120 秒超时），失败只告警并下次重试；`WakeSourcesSnapshot` / `SourceReloadReport` 增加 `dependencies` 结果，reload 报告列出配置更新与安装结果 |

## 工具链与代码风格

不写第二个格式化器：`.editorconfig` 定基础（UTF-8、LF、最终换行、2 空格；markdown 保留行尾空格），**Biome 同时承担格式化与 lint**，因此没有 Prettier/ESLint 双份配置需要同步。

| 文件 | 作用 |
|---|---|
| `.editorconfig` | 编辑器基础格式，任何编辑器都认 |
| `biome.json` | 格式化（双引号、分号、lineWidth 100、trailingCommas all）+ lint（`preset: "recommended"`，再收紧 `noExplicitAny`、`noUnusedVariables`、`noNonNullAssertion`） |
| `tsconfig.json` | 构建：ES2022 / NodeNext / strict / `noUncheckedIndexedAccess` / `verbatimModuleSyntax`，输出 `dist/` |
| `tsconfig.dev.json` | 类型检查：`noEmit`，同时覆盖 `src/` 与 `test/` |
| `package.json` | `pi.extensions: ["./src/index.ts"]`（pi 自行转译，git 安装免构建）、`pi.skills: ["./skills"]`；`files` 必须同时含 `dist`/`src`/`skills`；scripts：`check` / `build` / `lint` / `lint:fix` / `format` / `test` / `prepack` / `verify` |
| `.gitignore` | `node_modules/`、`dist/`、`.pi/`、`.tmp/`、`*.tsbuildinfo` 等 |

`dist/` 是构建产物，不入库；`*.tsbuildinfo` 同理。发布到 npm 走 GitHub Release 事件触发 `.github/workflows/publish.yml`，细节见 [1.0.0 发布支持落地记录](release-1-0-0-publish-support.md)。

## 外部参考

- [pi-background-tasks 源码调研](pi-background-tasks-源码调研.md) — 工具集、执行层、面板交互、已知硬伤
- [pi-loop 源码调研](./pi-loop-源码调研.md) — 调度器、触发系统、状态存储、为何 `/loop` 看不到命令

## 评审报告

| 报告 | 讲什么 | 状态 |
|---|---|---|
| [architecture-review-2026-11-17.html](../../docs/reviews/architecture-review-2026-11-17.html) | 九张卡的架构评审：面板无接口、唤醒投递在组合根、记录渲染写两遍、format 是四个模块、并行索引、行投影抄三遍、启动台阶两遍、两个 store 各造 hub、id 解析七遍；含删除测试判决表 | 九张卡已全部落地（十一个提交）；评审后的收尾也在：`WakeDesk` 自带用例、`suspicious/noImportCycles` 管住环依赖，报告保留为决策依据 |
| [architecture-experience-review-pending.md](../../docs/reviews/architecture-experience-review-pending.md) | Windows Shell 探测、前台接管 60s 冷却、等待窗口/输出预算、Loop 调度持久化、配置校验与热更新五项待审查项 | 待执行（用户提供的审查清单，不属于 v1 实现工作） |

## 未决问题

- **Loop 首发是否支持 cron**：现按“只做间隔触发”暂定。若日常用法是“每天 9 点”，cron 必须进 v0.1，且要补一份 ADR 说明解析器与秒级边界。
- **`.pi/tasks/` 的 TTL 清理**：已延后，解锁条件是磁盘体量成为实际困扰。

## 维护约定

- 新增 ADR 时在本页表格追加一行；ADR 被推翻时状态改 `superseded by ADR-NNNN`，不要删行。
- 文档与代码冲突时，先判断哪边是对的，再改另一边，并在本页记一句；不允许两边各自演化。
