# 0069 事件 loop 的过期由泵收尾：无事件也按时完成并退订

## 状态

已接受（2026-12-29）

### 问题

`pretty_task_loop_create_event` 的 `expiresIn` 会落成 `expiresAt`（`src/tasks/loop/loop-tasks.ts:828`），但事件 loop 没有 `nextFireAt`，`LoopTasks.pumpOnce`（`src/tasks/loop/loop-tasks.ts:1394`）只遍历 `prompt-loop` 与 `cmd-loop`；`expiresAt` 只在 `wakeEvent`（`src/tasks/loop/loop-tasks.ts:690`）和 `resume` 动作里检查。结果：设了 `expiresIn` 的事件 loop 只要没有新事件到达，过期后永远停在 `running` + `listening: true`，源订阅和 presence 不释放；重启时 `EventRuntime.attach` 还会照样恢复它。定时 loop 的过期则由 `commonDueCheck` 每个泵 tick 收尾。

### 决定

- `LoopTasks.pumpOnce` 对 `kind === "event-loop"` 且 `status === "running"` 的记录检查 `expiresAt`，到点调用 `endRecord(record, at, "completed")` 并随会话持久化；不依赖事件到达。未监听的事件 loop 同样到点完成。
- `EventRuntime.releaseEndedLoops()` 遍历活动会话已订阅的 loop id，对已不是 `running`/`paused` 的 loop 调用 `releaseEndedLoop`，把 `listening` 置回 false、退订并在最后一个监听者离开时停止源、删除 presence。`src/index.ts` 的 `pumpSafely` 与返回控制器上的 `pump` seam 在 `loops.pump(...)` 之后调用它。
- `paused` 的事件 loop 不在泵里收尾（与定时 loop 一致；`resume` 时会检查过期并完成）。
- 过期收尾只把记录标记为 `completed`，不触发 wake、不追加 `USAGE_SPEC` 或工具描述、不新增设置或环境变量。
- 文档：本 ADR 与 `.llm-wiki/wiki/syntheses/pi-pretty-task-文档索引.md` 的一行索引。

### 后果

事件 loop 的 `expiresIn` 与定时 loop 一样按时间生效；过期后最多一个泵 tick（默认 1 秒）内变为 `completed` 并退订。过期不发通知（定时 loop 也不发）。`maxFires` 的自动退订路径不变。

### 测试

- `test/unit/source-commands.test.ts`：`create_event` 带 `listen: true` 与 `expiresIn: "1s"`，源被 watch；时钟前进 1 秒后调 `harness.pump`，事件 loop 变 `completed`、`listening: false`，源收到 `stop`；全程没有任何事件到达。
