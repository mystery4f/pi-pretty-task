# 0061 — `/pretty-task-test-source`：默认只读复用面板读模型，`--listen` 在隔离上下文里有界试跑

## 状态

已接受（2026-12-28）

实现 [ADR-0056](0056-wake-sources-are-zero-import-factories.md) 延后的 `/pretty-task-test-source` 调试命令（#88），沿用 [ADR-0057](0057-wake-sources-are-typescript-workspaces.md) 的 TypeScript 唤醒源工作区契约。不新增模型工具、不新增设置或环境变量、不触发模型调用。

## 背景

ADR-0057 之后，写一个 `.ts` 唤醒源要同时面对发现、项目级信任、依赖安装、TS 类型剥离、语法/形状检查几道关。出错时使用者只能看面板的唤醒源区或 `/pretty-task-reload-sources` 报告，或者建一个真实事件 loop 再 `/listening on` 来观察 `emit`。

真实监听不适合当调试手段：它会启动真实 `watch()`（可能发网络/API 请求），把游标写进真实的 `ctx.state`，把 key 记进每个 loop 记录的 200 key 去重窗口并更新 `lastEventAt`/`lastError`，还可能唤醒一个真实 loop、产生一次模型调用。调试时最想知道的恰好是这些副作用之前的事：源有没有被找到、有没有被信任、为什么跳过、`describe` 是什么，以及 `watch()` 到底会发出哪些 key。

面板的唤醒源区已经有一套唯一的读模型（`src/ui/tasks-command.ts` 里 `panelSourceFor` 的 `wakeSources()` 闭包）：调用 `EventRuntime.wakeSources(scope)`（`src/tasks/loop/event-runtime.ts`）拿到源快照条目和 presence 监听者，再合并 `loops.list(scope)` 里的 `lastEventAt`/`lastError`，在 `src/ui/panel/wake-sources.ts` 映射成 `found` / `pending confirmation` / `skipped: reason` / `load failed: reason`。命令如果另写一套扫描与文案，两处迟早对不上。

## 决策

### 命令与参数

- 新命令 `/pretty-task-test-source`，注册在 `src/ui/source-commands.ts` 的 `registerSourceCommands` 里，与 `/pretty-task-reload-sources`、`/pretty-task-trust-source` 同前缀。
- 语法只有两种：`/pretty-task-test-source <id>` 默认只读；`/pretty-task-test-source <id> --listen <seconds>` 有界试跑。`<id>` 必须第一个；`<seconds>` 是 1–600 的整数，不支持小数、0、负数或超过 600，也不静默截断到边界，不合格就给用法和原因。
- 缺少 `<id>`、未知参数、多余参数、`--listen` 缺时长：报用法，并列出当前已发现的源（有 id 的列 id，没 id 的列文件名），不启动任何东西。
- 命令只用 `ctx.ui.notify` 输出，不注册工具，不进 `USAGE_SPEC`，不新增设置/环境变量，不向 loop 发消息，不触发模型调用。
- `<id>` 解析：先按已加载源的 `id` 精确匹配；未命中时按源文件名（带或不带 `.ts`）匹配那些还没暴露出模块 id 的条目（信任待确认、读取失败、导入失败、形状失败——这些没有 import 过，根本没有 `id`）。只读模式命中多条时全部列出；`--listen` 命中多条又不是唯一已加载源时拒绝并列出候选。

### 默认只读

- 不 import 源、不调用 `watch()`、不写源状态/presence/loop 记录/去重窗口、不唤醒任何 loop。数据只来自当前会话的读模型。
- 把 `panelSourceFor` 的 `wakeSources()` 闭包抽成一个共享读函数，面板与命令都调它：同一份 `EventRuntime.wakeSources(scope)`（含快照与 presence 探活）加同一份 `loops.list(scope)` 合并；状态/监听/最近事件/错误的纯文案也抽成共享函数，`src/ui/panel/wake-sources.ts` 的 `stateText` 与命令共用，避免两份映射。
- 会话里还没有快照时，`EventRuntime.wakeSources(scope)` 会经 `ensureSnapshot` 跑一次正常的源加载（含 ADR-0057 的工作区配置补齐与依赖安装，以及 presence 探活清理），和打开面板唤醒源区是同一路径；这仍不启动任何 watch。
- 输出逐项列出：源 id（无 id 时用文件名）、层级（builtin/user/project）、文件路径、`describe`（没有写 `(none)`）、当前状态（`found` / `pending confirmation` / `skipped` 带 code 与 reason / `load failed` 带 code 与 reason）、监听状态（`listening`/`idle` 与监听者：本会话 / `@短id`）、最近事件（从未或时间与多久以前）、最近错误（无或原文）。多条命中按条目分段列出。
- 没找到 `<id>`（unknown id）时给一行 `No wake source with id "<id>".`，列出已发现的 id 和未加载条目文件名（空则写 `none`），并提示：刚改过文件先 `/pretty-task-reload-sources`；项目源未信任用 `/pretty-task-trust-source <path>`。

### 有界试跑 `--listen <seconds>`

- 只对状态 `found` 的条目开放。信任待确认、跳过、加载失败的条目直接拒绝，原样显示状态、reason 和下一步（例如 `/pretty-task-trust-source <path>`），绝不为了试跑去 import 一个未信任或检查失败的模块。
- 隔离实例：不使用运行时已经持有的那个 `LoadedWakeSource`，也不停止或重启真实 watch。每次试跑重新读文件、重新计算 hash 并做当前信任检查、检查 `apiVersion` 与形状、用单独的 cache-busting 查询串 import 一次（真实 watch 用不同的 URL，模块级状态不共享），调用工厂函数得到新实例；内置源直接用内置源对象。真实监听者继续照常运行。
- 临时上下文：`dir` 仍是源文件所在目录（源读同目录的配置/凭据与真实运行时一致）；`now()` 用真实时钟；`apiVersion` 同真实值；`state` 是只在内存里的临时存储，每次试跑从空开始（`get()` 返回 `undefined`），不读也不写真实的 `<project>/.pi/tasks/<session>/sources/<id>.json`，试跑结束就丢弃，真实游标原样不动；`poll` 用临时定时器并复用 `WakeSourceContextController` 的节奏与跳过重叠语义，结束统一清理；`log`/`notify` 不落到真实输出，收集进试跑报告。
- 事件出口：`emit` 只进试跑收集器，不经过 `EventRuntime` 的 `enqueue`/`handleEvent`，不读不写任何 loop 记录的 `dedupeWindow`、`pendingWake*`、`lastEventAt`、`lastError`，不写 presence，不调用 `pi.sendMessage`，不唤醒任何真实 loop。key 用与真实路径相同的 `normalizeWakeEvent(input, now)` 处理后再显示。试跑不模拟去重（每个 loop 的去重窗口属于各自记录，试跑里的环不代表任何 loop），重复 key 照原样列出。
- 启动 `watch()` 之前先 `ctx.ui.notify` 一条警告：`watch()` 会真实运行，可能发起真实网络/API 请求或读取源目录旁的凭据；这次状态是临时的，游标不会保存，不会唤醒任何 loop，已有监听不受影响。结束报告末尾再写一句同样的提醒。不再弹确认框，敲了 `--listen` 就是同意。
- 事件收集后在结束时一次性输出，不逐条弹通知：每个事件一行 key 与 `at`（`at` 未给时用规范化后的时间）；最多显示 50 条，超出写 `… N more event(s) not shown`，总数照算。`log` 与 `notify` 各最多显示 20 条，同样带省略计数。结束摘要写试跑时长、事件总数、日志条数、以及 `watch` 是到点、提前返回、抛错还是被停止。
- 生命周期：到点、`watch()` 同步抛错或 Promise 拒绝、`watch()` 提前返回（不空等到点）都进入同一个 `finally` 清理。清理先把收集器标为结束（此后的 `emit`/`log`/`notify` 丢弃），调用 `stop()` 一次并等待最多 5 秒（可用测试注入缩短；超时写 `stop timed out after 5s`，超时/抛错都不阻止后续清理），然后清掉临时 `poll` 定时器，丢弃临时 state。`watch` 失败、`stop` 失败都写成报告里的可读一行，命令仍正常返回。

### 可读错误

| 情形 | 判定来源 | 输出与下一步 |
| --- | --- | --- |
| 缺 id / 坏参数 / `--listen` 时长不合法 | 命令解析 | 用法、原因、已发现源列表；不执行 |
| unknown id | 条目里没有匹配的 id 或文件名 | `No wake source with id "<id>".` + 已发现源列表 + reload/trust 提示 |
| 源文件缺失或读不了 | 条目的 `read-failed` | 显示文件路径与 loader 的 reason（`could not read source file: …`）；提示检查路径后 reload |
| 项目源未信任或信任后改过 | 条目的 `trust-required` / `trust-changed` | 显示 `pending confirmation` 与 reason，给出 `/pretty-task-trust-source <path>`；`--listen` 拒绝且不 import |
| 语法错误 / 缺少依赖 | 条目的 `import-failed` | 原样显示 Node 的导入错误消息（含源文件路径与缺失包名）；提示修好后 `/pretty-task-reload-sources` |
| 工作区依赖安装失败 | 快照的 `dependencies` 结果 | 显示失败的目录与 detail（`Workspace dependencies failed: <dir>: <detail>`）；提示修好 `package.json` 后 reload |
| `apiVersion` 不支持 / 形状不对 / 工厂抛错 | `unsupported-api-version` / `invalid-shape` / `factory-failed` | 显示状态、code 与 reason；`--listen` 拒绝 |
| 重复 id | 条目的 `duplicate-id` | 显示被谁挡掉（builtin > user > project）；`--listen` 拒绝 |
| 试跑中 `watch` / `stop` 失败 | 抛出或拒绝的消息 | 显示失败阶段与消息；已做的清理（停定时器、丢临时 state）照常完成 |

### 复用与落点

- 从 `src/sources/loader.ts` 抽出单源检查与 import 步骤（读文件、hash、当前信任检查、`apiVersion`/形状校验、cache-busted import、工厂调用），loader 照旧用它绑定真实 `SourceStateStore` 和真实目录；试跑用同一份检查，只换成内存 state、临时上下文与试跑事件出口。信任规则、错误码与文案只留一处。
- 试跑逻辑放 `src/sources/` 下独立模块（不塞进 `src/ui/source-commands.ts`），时间、定时器、import、stop 超时都可注入，命令层只负责解析参数与排版输出。
- 共享读模型从 `panelSourceFor` 抽出，面板的渲染与行为不变。

## Considered Options

- **在真实事件 loop 上 `listen` 一次看输出（不做）**：会推进真实游标、写去重窗口和 `lastEventAt`，还可能唤醒 loop 产生模型调用，调试一个源不该先改变它周围的真实状态。
- **只做只读检查，不做 `--listen`（不做）**：看不到 `watch()` 实际发出的 key，也验证不了源在真实节奏下的 `poll` 行为。
- **`--listen` 每次弹二次确认（不做）**：显式敲了参数就是明确授权，启动前一条警告与报告末尾提醒足够；弹窗会打断脚本化使用。
- **用临时文件保存试跑状态再删除（不做）**：崩溃会留下垃圾文件，且又走了一遍真实 store 路径；内存 state 已足够隔离游标。
- **命令自己扫目录、自己映射状态文案（不做）**：与面板的读模型和文案两处维护，一边改了另一边就飘。
- **直接把正常 loader 跑一遍当试跑（不做）**：loader 会把真实 `SourceStateStore` 绑到实例上并走运行时监听路径，隔离无从保证；只抽单源检查步骤复用。
- **在试跑里模拟每个 loop 的去重（不做）**：去重窗口按 loop 记录各自独立，试跑里的临时环不代表任何真实 loop，直接列 emitted key 更诚实。
- **把调试命令做成模型工具（不做）**：本命令是给人排查源用的，做成工具会占提示词预算并诱导模型调用，还要触发模型回合。

## 后果

- 新增一个人类调试命令；工具清单、`USAGE_SPEC`、设置项、环境变量和模型调用都不变。
- 默认模式只读源快照与 loop 统计，不 import、不 watch、不写游标/去重/presence；但会话内尚无快照时会触发一次正常源加载（与打开面板唤醒源区相同，可能补工作区配置并安装依赖）。
- `--listen` 仍会真实执行源的 `watch()`（网络/API/读凭据无法隔离，只能明确警告）；隔离的是插件侧状态与唤醒链路。不守规矩的 `stop()`（抛错、挂起）不会卡死命令：最多等 5 秒，报告写明，临时定时器与收集器照常清掉。
- 共享文件改动：`src/sources/loader.ts` 抽出单源检查、`src/tasks/loop/event-runtime.ts` 的读模型是否需要暴露 `dependencies` 供依赖失败提示、`src/ui/tasks-command.ts` 抽出共享读函数、`src/ui/panel/wake-sources.ts` 抽出共享文案、`src/ui/source-commands.ts` 注册命令。
- 文档更新（实现时做）：`README.md` 的唤醒源一节与命令表加 `/pretty-task-test-source`（只读字段、`--listen` 警告与隔离边界）；`skills/pretty-task-sources/SKILL.md` 的验证段落把「这个版本没有 test-source 命令」换成默认只读与有界试跑用法；ADR-0056 的延后项标注由本 ADR 落地；文档索引补本 ADR 行。
- 测试计划（实现时做）：
  - 读模型一致性：同一组条目下面板与命令输出的 id/状态/reason/监听者/`lastEventAt`/`lastError` 一致；只读调用不触发 watch/import 之外的写，不改源状态文件、loop 记录、去重窗口与 presence。
  - `<id>` 解析：已加载 id 精确命中；未加载条目用文件名带或不带 `.ts` 命中；unknown id 与多条命中各自的行为；只读模式列出 pending/skipped/failed，`--listen` 对非 `found` 条目拒绝且不 import。
  - 参数校验：缺 id、未知参数、多余参数、`--listen` 缺值、0、负数、小数、601、非数字都给用法或原因，不静默截断。
  - 试跑隔离：临时 state 每轮从空开始且不落盘，真实游标不动；同源真实 watch 正在监听时试跑不打断它、模块级状态不共享；不写 loop 记录/去重窗口/`lastEventAt`；不调用 `sendMessage`、不唤醒 loop；重名 key 照常列出。
  - 输出与上限：key 经 `normalizeWakeEvent` 清洗；事件超过 50 条、log/notify 超过 20 条时截断并给出未显示计数；警告文案含真实网络/API 调用与「不保存游标/不唤醒 loop」，并且在 `watch()` 启动前发出。
  - 生命周期：到点触发 `stop` 一次并清掉临时 `poll` 定时器；`watch` 提前返回不空等；同步抛错、异步拒绝、`stop` 抛错、`stop` 挂起（注入超时）都有可读输出且清理完成；`stop` 之后的 `emit`/`poll` 回调被丢弃。
  - 真实 `.ts` 源走一次真实 Node import（不用假 importer），验证类型剥离正常、缺依赖时的 `import-failed` 文案可读。

## 相关

- [ADR-0056](0056-wake-sources-are-zero-import-factories.md)：延后 `/pretty-task-test-source` 调试命令。
- [ADR-0057](0057-wake-sources-are-typescript-workspaces.md)：`.ts` 工作区、信任、依赖安装与 reload 报告。
- 工单 #88。
