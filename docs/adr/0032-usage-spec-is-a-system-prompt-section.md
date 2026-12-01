# 0032 — 使用规范作为一个系统提示词节注入

## 状态

已接受（2026-12-01）。取代 ADR-0028 的落点（`promptGuidelines`），保留其判据与运行时纠偏。

## 背景

ADR-0028 把「起命令前的三选一」写成 `RUN_CHOICE_GUIDELINES` / `WAIT_CHOICE_GUIDELINES` 两个常量，交给 pi 拼进系统提示词的 Guidelines 段。issue #55 又往里加了两条（并行启动、路由）。累积下来的问题有三个：

- **形状不对**。`promptGuidelines` 是平铺的子弹，每条必须自报工具名（「When `pretty_task_bg_run` …」），否则读者不知道它属于谁。十一个工具的规则混在一张清单里，模型要自己按工具名过滤。
- **该写哪一层没定过**。`pretty_task_bg_run` 的描述当时同时在做三件事：讲这个工具干什么、讲什么时候该等、列出可用模板名。「带 `wait: true` 就在命令结束时作答」这句话在 `wait` 参数描述里已经有了原文，描述里再写一遍是第二份副本——ADR-0028 的修订段已经在打这场补丁，但边界没立规矩，下一句重复还会长出来。
- **规范不止「起命令」一件事**。三个家族十一个工具，跨家族的关系（一个任务只挂一个唤醒通道）没有家；而 `loop_*` 六个工具一条 guideline 都没有。

## 决策

### 三层分工

模型读到的文字分三层，一句话只能属于其中一层：

- **工具描述**：这个工具干什么，一句话。它是模型挑工具的依据，不能删。
- **参数描述**：这个参数在这次调用里是什么意思，包括它接受哪些值。运行时才知道的取值域（模板名、允许的 shell）在注册时生成进参数描述——模型不看见就不可能调它，而参数描述同样是每一轮的前缀，配置改完 `/reload` 即生效。
- **使用规范**：调用之间的关系——同一轮里几条命令怎么排、任务和读它的那趟轮次怎么配、被杀掉的任务算什么。跨调用、跨工具的要求都归这里。

判断一句话属于哪层：换一次调用就变吗？只对一个参数成立吗？两个都否 → 进规范。

### 落点：`systemPromptOptions.sections`

`before_agent_start` 返回 `systemPromptOptions`，把规范作为一个 `<pretty-task>` 节挂进 `sections`（pi 的 `systemPromptOptions.sections` 是「按 tag 名索引的自定义 XML 包裹节」）。不选 `promptGuidelines` 的原因是形状：规范有结构，按工具分块，而 guideline 只能是平铺子弹且每条要自报工具名。

缓存上两者等价：pi 对 `sections` / `promptGuidelines` 的改动做 diff，只把变化的部分补成一条 system 消息，已缓存前缀不重付；返回 `systemPrompt` / `forceSystemPrompt` 才是整段替换，必然 miss。规范文本是编译期常量，没有随轮次变化的内容，成本只付会话第一轮。

### 只在需要时注入

`systemPromptOptions.selectedTools` 里至少有一个本插件工具才注入。子代理、只读审阅会话没有这些工具，白拿一节规范既费 token，又给了它一份指向不存在的工具的说明书。

### 分块规则

- 一条规则只写在它那个工具的块里。**别的工具名出现时只能是「不要用我」的否定句**，不能顺带写它的用法——否则同一个工具在规范里有两处说明，改一处忘一处。
- 跨工具只剩一条：一个任务只挂一个唤醒通道（轮次起的归轮次，循环起的归循环）。
- 面板 `/tasks` 不进规范：模型按不了斜杠命令。

### 文件落点

- 规范文本 `USAGE_SPEC`、节 tag、按 `selectedTools` 判断是否注入的纯函数 → `src/prompt/usage-spec.ts`。规范服务三个家族，放进 `src/tasks/process/` 会把依赖方向反过来。
- `before_agent_start` handler 写在 `src/index.ts`：本仓库全部 `pi.on` 注册都在那一处。
- `RUN_CHOICE_GUIDELINES` / `WAIT_CHOICE_GUIDELINES` 连同由它们派生的 `promptGuidelines` 整块删除。规范是唯一一份，不做兼容层。

### 描述与参数描述跟着收

- `pretty_task_bg_run` 的描述收到一句「在后台跑一条命令，立刻返回 task id，不等」。删掉的两句是 `after` / `wait` 参数描述的原文复述；模板名列表与「名字在加载时捕获、每次调用重读」一并迁入 `template` 参数描述末尾——它是 `template` 这个参数此刻的取值域，不是这个工具的用途。
- 长度断言的对象随之从工具描述移到 `template` 参数描述，否则那段预算没人管。
- 与 `pi-plugin-tools` 的两条要求冲突时这样处理：描述应说「什么时候用、什么时候不要用」——「不要用」的一半是跨工具的（几秒结束的事交给 bash、别用 sleep 冒充循环），落在该工具自己的规范块里；运行时取值必须在注册时可见——模板名搬进参数描述而不是删掉。

### 仓库里留一份可审的副本

`AGENTS.md` 的「Tool text」一节写同样的规范原文，供整段通读与评审；`test/unit/usage-spec.test.ts` 比对两处文本，任一处改动未同步即红。这是有意的第二份位置，靠断言约束，不靠记性。

## 判据

单测三件事：

- 规范文本逐字钉住（改动即红，逼人同步 ADR 与 `AGENTS.md`）。
- 长度不超上限：实测 `USAGE_SPEC` 2223 字符，单测上限 2600；`pretty_task_bg_run` 的描述 78 字符，`template` 参数描述在 40 个长模板名的最坏情形下仍收在 900 字符内。
- `selectedTools` 里没有本插件工具时不注入。

行为判据沿用 ADR-0028 的脚本：`node scripts/wait-stats.mjs` 打印 `wait: true` 占 run 的比例、run → wait 相邻率与逐轮缓存命中。规范换成新节之后，缓存仍应只有每个会话第一轮 miss。

issue #55 的「同一轮里 ≥2 次 `pretty_task_bg_run` 的回合占比」需要脚本先有这个计数（当前 `scripts/wait-stats.mjs` 没有冲突语义，也没有同轮计数），落地后补，不靠印象判。

## 不变的东西

- `WAIT_AFTER_RUN_NUDGE` 保留：它是一次性的运行时纠偏，只在检测到「起了任务马上又 `bg_wait`」时出现，不是每轮重付的前缀。
- ADR-0025 / ADR-0027 的机制不动：四种等待结束方式、`waitSeconds` 只结束等待、`ctrl+shift+b` 放走调用。
- 十个 `PI_PRETTY_TASK_*` 环境变量继续冻结。
- 规范不写进任何用户的 `AGENTS.md`：它属于插件，装完就该生效。
