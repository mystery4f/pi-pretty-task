# 0056 — 唤醒源改成零 import 的 ctx 工厂：插件做去重、多会话不设锁、忙时挂起补发

## 状态

已接受（2026-12-27）

本文部分取代 ADR-0031（公开子路径 `pi-pretty-task/sources`、`TriggerSource` / `TriggerSignal` / `pollSource`、`loopId`）与 ADR-0036（单机租约与心跳、`lastSignalKey`、`trigger.key`、忙时跳过）。是经过两轮 grill（六问定稿 + 网页评审五条微调）后的最终设计，第一版尚未实现。

> 部分被 [ADR-0057](0057-wake-sources-are-typescript-workspaces.md) 取代（2026-12-28）：源改为可装第三方依赖的 `.ts` 工作区，删除零 import 校验与 `.mjs` 限制，reload 自动补配置并安装依赖；其余决策不变。
> 部分被 [ADR-0058](0058-wake-event-payload-and-detail-fetch.md) 取代（2026-12-28）：事件可带限长、截断标记清楚的不可信 payload 与边界块，并新增按 key 取详情的 `pretty_task_wake_detail` 工具（源可选 `fetchDetail`）；去重仍只看 key，其余决策不变。
> 延后的 `watch(emit, signal)` 的 AbortSignal 已由 [ADR-0060](0060-wake-source-watch-takes-an-abort-signal.md) 落地（2026-12-28）：可选第二参数，停止时 abort 并仍调用幂等 `stop()`；其余决策不变。
> 延后项 `/pretty-task-test-source` 已由 [ADR-0061](0061-test-source-is-read-only-and-trials-in-isolation.md) 落地（2026-12-28）。
>
> 部分被 [ADR-0059](0059-per-loop-params-select-a-source-instance.md) 补全（2026-12-28）：延后项「按 loop 透传 `params`」定稿为按 `(sourceId, canonical params)` 的独立源实例；`ctx` 增加可选 `params`，`ctx.state` 隔离键含实例身份（无参数仍是 `(sessionId, sourceId)`）。
> 部分被 [ADR-0064](0064-machine-wide-wake-source-event-bus.md) 修订（2026-12-28）：`settings.wakeBus.enabled` 开启时，多个会话共享每个实例唯一一次 `watch()`，`ctx.state` 改为机器实例级按 scope/params 隔离，事件历史由总线唯一写者合并；关闭总线时本文行为不变。
> 部分被 [ADR-0062](0062-exclusive-wake-source-is-a-hint-not-a-lock.md) 取代（2026-12-28）：源可声明自己独占（可选 `exclusive` 布尔字段），面板、listen 与测试路径只做冲突提示，不设锁、不拒绝监听；presence 形状与无锁行为不变。

## 背景

ADR-0031 把源接口冻结成 `pi-pretty-task/sources` 子路径导出的类型，并要求使用者写 `.mjs` 时 import 插件包。这带来三个问题：编辑器（VSCode / WebStorm / Zed）对零配置的 `.mjs` 找不到模块会报错；接口一发布就锁死，形状变一点就是破坏性变更；源需要知道 `loopId`，可「一条事件唤醒哪些 loop」应当是监听侧的决定，不该由源点名。

ADR-0036 把事件 loop 定成第三子类，但三处假设在真实用法里站不住。一台机器只有一个租约持有者：邮件、PR 这类只读源，本来就可能被多个 pi 会话各自监听、各干各的活，用一个锁挡掉是错的。去重只记一个 `lastSignalKey`：它只能挡紧挨着的重复，源一旦重放几条旧事件就漏，而「同一事件永远同一 key，去重全押在 key 上」的承诺只是空话。上一发没结束就把新事件记成 `missedFires` 并跳过：源的游标已经推进，这封邮件可能永远不醒，等于丢事件。

## 决策

### 术语

- 插件已有 **Signal**（命令 loop 某次退出码命中 `notifyExitCodes` 的结局），新概念不叫 signal：使用者写的源叫 **Wake source**，源报出的一件事叫 **Wake event**（`{ key, at }`）。
- 插件只提供基座和接口，不内置具体源（邮件、PR、飞书、QQ 等由使用者自己写）。预留内置源注册表，给以后随包带的源留位置。

### 零 import 的源契约

- 源文件是零 import 的 `.mjs`，形状是：

```js
export default (ctx) => ({
  id,            // 必填，非空字符串
  describe?,     // 可选，给面板/命令行看的说明
  watch(emit),   // 必填，副作用全放这里
  stop(),        // 必填，幂等
});
```

- 工厂阶段禁止 I/O、建连接等副作用，所有副作用放进 `watch()`：这样重载时才能先加载并校验新源，通过后再 `stop()` 旧源，不会新旧抢同一个连接。`stop()` 幂等，`stop()` 之后迟到的 `emit` 必须丢弃。
- 不再有 `pi-pretty-task/sources` 子路径导出，不再有 `TriggerSource` / `TriggerSignal` / `pollSource` 这些包内类型，也不需要 `loopId`。
- `ctx` 是插件给源的唯一入口：`apiVersion`、`now()`、`log()`、`notify()`、`poll(intervalMs, tick)`、`dir`、`state.get()` / `state.set()`。
- `ctx.poll(intervalMs, tick)`：插件负责定时，跳过重叠（上一次 tick 还没结束就跳过本次），失败退避；定时器绑定在当前 `ctx`，`stop()` 或重载时自动清理。
- `ctx.state` 按 `(sessionId, sourceId)` 隔离，提供 get/set，由插件落盘：这就是源的游标（看到哪封邮件、哪个 PR）。源自己的配置与凭据放源文件旁边（`ctx.dir`），项目级目录里的源不要放密码，凭据放用户级或环境变量。
- 冷启动无游标时只记基线，不吐旧事件；有游标时从上次位置续接。
- 兼容：接口只加可选字段、只往 `ctx` 加可选成员，不改已有语义；破坏性改动走 `apiVersion` v2（源可选声明自己按哪版写），插件遇到比自己新的版本就拒绝加载并提示。

### 目录、发现与信任

- 目录两层：用户级 `$PI_CODING_AGENT_DIR/pretty-task/sources/*.mjs`（默认 `~/.pi/agent/pretty-task/sources/`），项目级 `<project>/.pi/pretty-task/sources/*.mjs`。`session_start` 扫描，不递归子目录，不自动热重载。
- 同 `id` 的优先级：内置源 > 用户级 > 项目级。冲突时只留优先级高的，其余跳过并通知，不静默覆盖。
- 用户级源直接加载；项目级源默认不执行：扫描到后列为「待确认」并通知，用户显式信任后才加载。信任清单记文件路径 + 内容 hash，文件改动后要重新确认；确认命令 `/pretty-task-trust-source`。
- 加载失败（语法错误、缺依赖、校验不过）只跳过那一个文件并记原因，不影响其它源与主扩展。
- 按需启停：扫描只加载模块，不 `watch()`；某个源的第一个 loop `listen` 时才调 `watch()`，最后一个 loop `unlisten` 时才 `stop()`；重载也只拉起当前有活跃监听的源，避免白耗配额或误推未监听源的游标。
- 显式重载命令 `/pretty-task-reload-sources`：重扫目录，用 `?t=时间戳` 绕过 Node 的 ESM 模块缓存；先加载并校验新源，通过后再 `stop()` 旧源并换上新源；新源坏了旧源继续跑。

### Wake event 与去重

- `emit({ key, at })`：`key` 必填非空字符串，同一外部事件永远同一 key、不同事件永远不同 key；`at` 可省，默认 `now`。
- `key` 入口清洗：过滤控制字符与换行、截断到 128 字符，非法直接丢弃（不唤醒、不报错给源），防止拼进唤醒文本时污染上下文。
- 插件做去重：每个 event-loop 的记录里保存最近 200 个 key 的环形窗口，随记录落盘，重启后仍有效；命中的 key 直接丢弃（不唤醒、不计数、不推进）。窗口满后很老的 key 再出现会再触发一次，接受。取代 ADR-0036 的单一 `lastSignalKey` 和 `trigger.key`。
- 去重按 loop 记录各自独立：多会话、多 loop 各自收到一次。
- 源的游标仍是源的事（`ctx.state`）：「别把读过的再发一遍」；插件的窗口是「发重了再挡一道」，两层互补。
- 不带 payload：外部正文不进上下文（模型会把外部内容当指令读）。唤醒文本 = loop 自己的 prompt（prompt 文件机制照旧）+ 一行纯数据：
  - 单个 key：`wake event: <source> · key <id>`
  - 合并多条：`wake event: <source> · keys k1, k2, k3 (+N more)`
  模型醒来自己按 prompt 去查；外部内容只当数据，不当指令。

### 事件 loop 与忙时挂起

- 第三种 loop `kind: "event-loop"` 沿用 ADR-0036：`EventLoopTask extends Omit<LoopBase, "schedule">`，`PromptLedLoop` 抽共用部分，`Task` 联合第五臂，id 前缀 `ev-`，store 5 → 6，走 ADR-0041 的 kind 模块。工具 `pretty_task_loop_create_event`、`pretty_task_loop_listen`、`pretty_task_loop_unlisten`，其余工具的动作 × 子类矩阵照 ADR-0036。
- `trigger` 只声明订阅哪个 source（`trigger: { source }`），没有 `trigger.key`；`listening` 布尔仍只存意图，重启按它恢复监听；新 loop 必须显式 `listen`，`listen` 幂等，`unlisten` 引用计数。
- 事件 loop 不再因为上一发没结束而丢事件：上一发在跑时，把到达的 key 挂起（最多保留最近 5 个 key 加总数，存进 loop 记录）；当前发结束后补一次唤醒，仍守 30 秒最小间隔 `MIN_FIRE_GAP_MS`。同一轮里多条事件压成一次唤醒，所有 key 都进去重窗口，唤醒文本列出 keys（`keys k1, k2, k3 (+N more)`）。不做通用队列或缓冲。取代 ADR-0036 的「忙时记 `missedFires` 与 `skipped`、不排队」。

### 多会话：不设锁，只留 presence

- 不做机器级租约锁，也不做独占/共享声明：多个 pi 会话可以各自监听同一个源、做不同的活，各自状态隔离；去重按 loop 记录各自独立（A、B 各收一次各做各的）；听不听由用户自己选。取代 ADR-0036 的 `sources/<id>.lease` 与心跳。
- Presence：各会话在 `listen`、`unlisten`、会话退出时写删自己的记录（`sessionId`、`pid`、`sourceId`），不设心跳定时器。面板读 presence 时用 `process.kill(pid, 0)` 探活，顺手清掉已退出的脏记录。
- 面板显示每个源：已发现 / 待确认（项目级）/ 已跳过（原因）/ 加载失败、谁在听（本会话与别的会话）、状态、上次事件时间、上次错误；event loop 行显示 source 与 listening。

### 命令与技能

- 命令统一 `pretty-task-` 前缀：`/tasks` 改名 `/pretty-task-tasks`，不留旧别名；新增 `/pretty-task-reload-sources`、`/pretty-task-trust-source`。
- 随包带技能 `skills/pretty-task-sources/SKILL.md`：接口契约、邮件与 PR 源示例、验证方法（reload / 面板 / loop_list）、常见坑；使用者的 agent 不看插件源码就能写源。

## Considered Options

- **继续用 `pi-pretty-task/sources` 子路径导出包内类型（ADR-0031，弃）**：零配置 `.mjs` 要 import 插件包，编辑器报找不到模块；公开面冻结后难改。改零 import + `ctx` 注入。
- **payload 进唤醒文本（不做，开延后票）**：外部正文有注入风险；以后要做时带截断和边界标签。
- **插件做 LRU/TTL 表去重（弃）**：状态大、写盘重；每个 loop 记录里 200 个 key 的环够用，源自己再用 `ctx.state` 记游标。
- **poll/watch 双模式导出（弃）**：两种源形状要两套判别；只留一种形状，轮询靠 `ctx.poll`。
- **按 loop 透传 `params`（不做，开延后票）**：同会话同源只有一个 watch，被多个 loop 共享，按 loop 传参会打架；不同配置写不同 id 的源。
- **机器级租约锁 / 心跳（ADR-0036，弃）**：多会话各听同一个只读源是正常用法，锁会挡掉；presence 只做可见性。
- **忙时跳过记 `missedFires`（ADR-0036，弃）**：源游标已推进，事件会丢；改挂起最多 5 个 key 加总数，结束后补一次唤醒。
- **`watch(emit, signal)` 的 AbortSignal（延后票）**：第一版只靠幂等 `stop()`。
- **`/pretty-task-test-source` 调试命令（延后票）**：第一版靠面板与 reload 验证。
- **事件历史记录（延后票）**：已由 [ADR-0063](0063-wake-event-history-is-a-sidecar-record.md) 落地（2026-12-28），每源一份 sidecar，只见证不改写唤醒语义。

## 后果

- 第一版范围：`event-loop` 第三种 loop（store 5 → 6）、`ctx` 源接口与目录发现、项目级信任表、`create_event` / `listen` / `unlisten` 三个工具、面板来源区、`/pretty-task-tasks` 与 `/pretty-task-reload-sources` 与 `/pretty-task-trust-source`、随包技能、文档与测试。
- 工具文字：三个新工具使工具数 11 → 14，`PROMPT_TEXT_LIMIT` 按实测从 15,700 抬到 18,000（沿用 ADR-0036 的实测与理由）。
- 延后项各自开票：事件 payload（截断 + 边界标签）、按 loop 透传 `params`、`watch` 可选 `AbortSignal`、`/pretty-task-test-source` 调试命令、共享/独占冲突提示与机器级事件总线、事件历史记录。
- README 的 event loop 小节与工具表、usage spec、预览文字金样、`.llm-wiki` 文档索引页在实现时跟着更新。

## 相关

- ADR-0031（部分被本文取代：公开子路径、`TriggerSource` / `TriggerSignal` / `pollSource`、`loopId`）
- ADR-0036（部分被本文取代：单机租约与心跳、`lastSignalKey`、`trigger.key`、忙时跳过）
- ADR-0041（每种 Task kind 一个模块）
- ADR-0024（prompt 文件）、ADR-0033 / ADR-0035（guard）
- #60（第一版实现票）
