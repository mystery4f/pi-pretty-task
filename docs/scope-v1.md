# pi-pretty-task · v1 范围

第一版只做一种 Task 的两个 kind：`process`（后台进程）与 `loop`（定时唤醒，带子记录 Iteration），共用同一个 Panel。
本文档回答三个问题：**做了什么、没做什么、没做的以后怎么开**。任何“延后”都必须写明原因与解锁条件，不允许无声缺失。

## 已定的事实前提

- pi 扩展提供 `pi.on("tool_execution_start")` / `tool_execution_end`（`docs/extensions.md:788-810`），可观测每一轮里的全部工具调用。
- 唤醒 LLM 用 `pi.sendMessage(payload, { deliverAs: "followUp", triggerTurn: true })`；pi-loop 用的是 `deliverAs: "steer"`（`src/runtime/notification-runtime.ts:446-464`），我们改用 `followUp` 排队。
- TUI 能力：`ctx.ui.setStatus`（状态栏一行）、`ctx.ui.setWidget`（编辑器上方常驻区）、`ctx.ui.custom`（浮层）、`pi.registerMessageRenderer`（自定义消息卡片）。

## 做（v0.1）

### Task · `kind: "process"`（后台进程）

| 能力 | 说明 | 复杂度 | 风险 |
|---|---|---|---|
| `pretty_task_bg_run` | 起后台进程，返回 id/PID/输出路径 | 中（Windows `cmd.exe /d /s /c` + POSIX `bash -c`、进程组、输出流） | 中：Windows 参数转义 |
| `pretty_task_bg_status` | 单条或全部快照 | 低 | 低 |
| `pretty_task_bg_logs` | 尾部输出拉取（供无 UI 场景与 agent 自查） | 低 | 低：需自带上限，防上下文被灌 |
| `pretty_task_bg_kill` | 先 SIGTERM/`taskkill /T`，宽限后强杀整棵进程树 | 中 | 中：残留后代进程 |
| 输出落盘 | `.pi/tasks/<sessionId>-<pid>/<taskId>.output` + `.json` | 低 | 低 |
| 输出上限 | 单任务默认 20MiB（`PI_PRETTY_TASK_OUTPUT_CAP_BYTES` 可配置，启动时校验），超限后截断并以 `output_cap` 终止 | 低 | 低（上游此处有 NaN 缺陷，我们在入口校验） |
| 运行超时 | `pretty_task_bg_run` 可选 `timeoutSeconds`，到点以 `timeout` 终止；默认不设超时 | 低 | 低：避免误杀验收里的 10 分钟长任务 |
| 前台命令改道（Detached） | 覆盖内置 `bash`/`powershell` 与 `!` 命令，由本扩展 spawn；快捷键或 `PI_PRETTY_TASK_FOREGROUND_TIMEOUT` 到点后不再等待，进程照跑并落成带 `origin: "foreground"` 的 Process task（ADR-0020，覆盖默认关闭） | 中（覆盖内置工具 + 前台登记 + 改道接缝） | 中：覆盖 bash 出错就砸在 agent 主工具上 |
| 完成通知 | `registerMessageRenderer` 渲染完成卡片 | 低 | 低 |

### Task · `kind: "loop"`（定时唤醒）与其子记录 Iteration

| 能力 | 说明 | 复杂度 | 风险 |
|---|---|---|---|
| `pretty_task_loop_create` | 间隔触发（`10s`/`5m`）或五段 cron（`0 9 * * 1-5`，按本地时区；六段带秒的写法明确拒绝并指向间隔写法，见 ADR-0006），投 prompt 唤醒 LLM | 中（定时器 + 唤醒投递） | 中：与 agent 忙碌状态交错 |
| `pretty_task_loop_list` / `pretty_task_loop_update` / `pretty_task_loop_delete` | 增删查改、暂停/恢复、`maxFires`/`expiresIn` | 低 | 低 |
| Iteration 记录 | 每次唤醒生成一条 Iteration，挂该轮全部工具调用（命令、起止时间、结果） | 中（事件订阅 + 归属判定） | 中：并行工具调用顺序 |
| 排队投递 | 到点时 agent 忙 → 排队到本轮结束（`followUp`） | 低 | 低 |
| 上限 | Loop ≤ 50、running Task ≤ 20 | 低 | 低 |
| cmd loop（`command` + `prompt`，不唤醒 LLM） | 定时执行一条命令：间隔或五段 cron、每次 fire 落一条记录（exit code、耗时、输出大小）；上一次还在跑则跳过本次，连续失败退避、信号结局 `signalRaised` 与 `notifyExitCodes`（ADR-0017、ADR-0018） | 中（调度 + 进程树 + 退避） | 中：只跳过不排队，避免静默叠加 |

### Panel 与 Status line

| 能力 | 说明 | 复杂度 | 风险 |
|---|---|---|---|
| 状态栏摘要 | `pi-pretty-task · 1 running · 2 loops` | 低 | 低 |
| `/pretty-task-tasks` 浮层 | 两行标题带（`── Background Tasks ──` + 各结局计数 Running / Succeeded / Failed / Timeout / Killed），三个标签页 `Processes`/`Loops`/`Chains`（`1`/`2`/`3`、`tab` 轮转，重开回上次的页）。每页只列根：链的步骤与循环的触发不占行，回车展开。行显示 name（用途描述）、id（`bg-`/`lp-`/`lc-`/`ch-` 前缀 + kind 标记）、状态、退出码、耗时与距上次更新的相对时间；按 `updatedAt` 降序；`h` 看历史，`f` 状态过滤，`o` 看其它会话（只读），`/` 进入搜索（子序列匹配 name/id/命令或 prompt/状态词，命中字符高亮，按命中质量排序，支持粘贴），`alt+q` 首次退出搜索、再次关闭面板 | 中（`ctx.ui.custom` + 键盘交互 + 单行输入 + 三页状态） | 中：终端尺寸、滚动与粘贴序列 |
| 详情页 | process：完整命令、输出尾部、退出码，`↑/↓` 滚动、`r` 恢复跟随、`←` 返回；loop：prompt-loop 的 prompt file 地址、至多三行预览与 `changed <时间>`（记录带 warning 时一并印出）、schedule、每次触发（cmd-loop）或 Iteration（prompt-loop）列表，选中触发可直接打开它的进程详情；chain：队列顺序、正在跑第几格、每格状态与退出码 | 中 | 中 |
| 快捷操作 | `k` 停止（循环/链为级联）、`a` 全部停止、`R` 重跑、`c` 输出路径、`h` 历史、`f` 过滤、`o` 其它会话、`x` 关闭 | 低 | 低 |

### 持久化与恢复

| 能力 | 说明 | 复杂度 | 风险 |
|---|---|---|---|
| 只读历史恢复 | 启动时回读当前会话目录 `.pi/tasks/<sessionId>/tasks.json`，历史任务进面板；残留 `running` 标 `interrupted` | 中（回读 + 去重 + 时间戳） | 中：跨会话归属（别的会话目录不读，避免它的 loop 唤醒本会话） |
| 保留期清理 | 会话目录按 `retentionDays`（默认 30 天）在日历上回收，过期的整个 `.pi/tasks/<sessionId>/` 连输出文件一起删（`src/tasks/base/retention.ts`，ADR-0029） | 低（目录 mtime 即「旧」，只有临删的目录才读） | 中：以目录为单位，误删风险只落在过期目录上 |
| 不接管进程 | 绝不尝试复活或接管上次遗留的进程 | — | — |

## 不做（明确移除）

| 移除项 | 来源 | 原因 |
|---|---|---|
| `bg_delegate` / `bg_result` / `fusion_*` | pi-background-tasks | subagent 能力已由其他插件承担，本插件不做第二套 |
| `bg_run_pi_attested` | pi-background-tasks | 依赖 provider/model 校验链路，与两个核心目标无关 |
| `anthropic-attribution` 扩展 | pi-background-tasks | 与本插件目标无关的独立扩展 |
| 自动更新检查 | pi-background-tasks | 引入网络请求与注册表依赖 |
| `Monitor*` 全家 | pi-loop | 被 Task + Iteration 取代；且它不落盘，正是要修掉的问题 |
| `Workflow*` / `Orchestration*` / `Task*` | pi-loop | 多控制器领域逻辑，与“看得到命令”的目标无关 |
| 常驻 dock widget | — | 见 ADR-0003 |

## 延后（有解锁条件）

| 延后项 | 原因 | 解锁条件 | 预估复杂度 |
|---|---|---|---|
| 六段 cron（带秒） | 秒级语义只由间隔写法承担，两套调度语义会互相打架 | 无（ADR-0006 已明确拒绝） | — |
| event / idle 触发 | 事件源语义（哪些事件、怎么去抖）需要单独设计；**时钟驱动的「订阅」已由 ADR-0018 收进 cmd loop，此处只剩不靠时钟的触发源** | 出现文件变化/webhook/idle 这类不靠时钟的触发源的刚需时；时钟订阅已在 ADR-0018 交付，不再是它的前置 | 中 |
| 重启后进程接管/复活 | 跨会话接管进程的收益低、误杀风险高 | 明确出现“长任务跨重启”刚需 | 高 |
| 任意外来工具转后台（MCP、自定义工具） | 改道需要子进程句柄；`tool_call` 在 execute 之前触发，外来工具起来之后无从接管（ADR-0020 明确不做） | pi 提供「工具调用脱离本轮继续跑」的原语，且该工具自身暴露句柄或阶段式结果 | 高（依赖上游） |
| 亚秒级 / 最小 1s 边界 | 唤醒 LLM 的最小有意义周期远大于 1s | 无（属于无意义优化） | — |

## v0.1 验收（五条）

- Windows 上跑通一条 10 分钟长任务，进程不掉。
- `/pretty-task-tasks` 能看到输出持续滚动。
- `k` 能杀掉整棵进程树，含子进程，无残留。
- 一个 `10s` 间隔的 Loop 连续触发 5 次，每次在面板里作为一条 Iteration 可见，且能看到该轮执行的命令。
- 重启后历史任务仍在面板中，残留 `running` 显示为 `interrupted`。
