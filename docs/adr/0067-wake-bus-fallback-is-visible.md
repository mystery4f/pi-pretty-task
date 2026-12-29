# 0067 总线回退到本地 watch 不再静默：会话侧 wake.log 与 `watch:` 行

## 状态

已接受（2026-12-29）

### 问题

机器总线（ADR-0064）打开后，源在总线的加载器里失败时（源用 Node 原生 `import()` 加载、没有转译器，CJS 依赖的具名导入如 `import { trim } from "lodash"` 会得到 `Named export 'trim' not found`），`EventRuntime.subscribe` 按设计静默退回本会话的本地 watch。回退走 `this.log(...)`，而组合根 `src/index.ts` 造 `EventRuntime` 时从未传 `log`，`event-runtime.ts` 的默认是空函数：会话照常唤醒，`pretty_task_wake_sources` 不显示 `bus` 还是 `local`，磁盘上也没有一行日志，排查只能读源码或猜。本机实测两次唤醒（两个 hc 会话各自本地的源）就是被这样误当成总线唤醒的。

### 决定

- `src/index.ts` 给 `EventRuntime` 传 `log`，由新模块 `src/tasks/loop/wake-log.ts` 追加写到 `<agentDir>/pretty-task/wake.log`：一行 `<ISO 时间> [wake] <消息>`；目录不存在就建，写失败吞掉（与总线守护进程 `writeLog` 同策略）。消息文本不改，订阅失败的原因就是错误原文。
- `EventRuntime` 给每个 watch 记 `localReason`（总线订阅失败的错误文本、`the wake bus disconnected`、`the wake bus is unavailable`），`wakeSources(scope)` 新增可选 `watches`：本会话每个实例的 `{ sourceId, params?, canonicalParams?, mode: "bus" | "local", reason? }`，无 watch 时省略。
- 共享读模型 `src/ui/wake-source-view.ts`：`PanelWakeSource` 新增可选 `watch: { mode, reason? }`，按 source id + 规范化 params 从 `watches` 挂到对应实例行；`formatWakeSourceDetail`（`pretty_task_wake_sources` 与 `/pretty-task-test-source` 共用）在 `listeners:` 后输出 `watch: bus` 或 `watch: local (<原因>)`。面板行不改（面板已有 ADR-0064 的 `bus` 行）。
- README 唤醒源一节写明 `watch:` 行、`wake.log` 位置与「总线和本地都用 Node 原生 `import()` 加载源，CJS 依赖具名导入可能失败」；`docs/configuration.md` 与 `skills/pretty-task-sources/SKILL.md` 各补一句；工具数量、参数、`USAGE_SPEC` 与 `PROMPT_TEXT_LIMIT` 不变。

### 后果

回退不再静默：源清单文字直接写出本会话是 `bus` 还是 `local` 以及原因，`wake.log` 留全文。代价是每次会话多一个追加写的小文件（只在配置事件、重连、失败时落行）和两个可选字段（`WakeSourcesState.watches`、`PanelWakeSource.watch`）；不监听该实例的会话看不到它的 `watch:` 行，非总线模式下的 `watch: local` 不带原因。

### 测试

- `test/unit/wake-log.test.ts`：`writeWakeLog` 建目录、按 ISO 时间加 `[wake]` 前缀追加多行，写失败不抛。
- `test/unit/wake-sources-tool.test.ts`：`pretty_task_wake_sources` 输出带 `watch:` 行（`bus` 与 `local (原因)` 两种）。
- `test/unit/event-runtime-wake-sources.test.ts`：`wakeSources().watches` 列出本地 watch 的 `{ sourceId, mode: "local" }`。
- `test/integration/wake-bus.test.ts`：总线订阅后 `wakeSources().watches` 为 `mode: "bus"`。
