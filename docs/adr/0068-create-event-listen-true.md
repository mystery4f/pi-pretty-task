# 0068 create_event 加 listen: true：建 loop 时一并开始监听

## 状态

已接受（2026-12-29）

### 问题

`pretty_task_loop_create_event` 建出的 event loop 以 `listening: false` 落盘（`src/tasks/loop/loop-tasks.ts:541`），必须再调一次 `pretty_task_loop_listen` 才会真正订阅源。两步语义有原因（`listening` 是持久化的意图，ADR-0056；重启时只恢复 `listening: true` 的 loop；监听按源实例引用计数），但常见用法就是「建完立刻想听」，多一次调用只是让模型多走一步，还容易在两步之间被别的调用打断。

### 决定

- `EventCreateParameters`（`src/tasks/loop/tools.ts:183`）新增可选 `listen: Type.Optional(Type.Boolean())`，默认 `false`。
- `createEvent.execute` 在 `loops.createEvent(...)` 成功之后，若 `params.listen === true`，用与 `pretty_task_loop_listen` 相同的路径（`events.wakeExclusiveNotice` + `events.listen({ ...scopeOf(ctx), id })`）把 loop 置为监听；`loops.createEvent` 与 `CreateEventLoopInput` 不动：监听属于 `EventRuntime`，不属于 loop 存储层。
- 返回文本分叉：未传 `listen` 时保持原句「It is not listening yet: call pretty_task_loop_listen id=…」；`listen: true` 且监听成功时为「Created and listening for event loop …」，独占源的提示照常附在末尾。
- 监听失败（源未加载、runtime 不可用等）时**保留已建的 loop**，返回「Created … but listening failed: <原因>」或「… but listening was not started」并附上手动 `pretty_task_loop_listen` 的提示，不删除记录、不吞错误。
- 默认值、`listening` 字段的持久化语义、`unlisten` 与 `maxFires` 自动取消监听的路径都不变；`pretty_task_loop_listen` 工具仍保留用于事后开听。
- 文档：`src/prompt/usage-spec.ts` 的 `create_event` 一行补「(or listen: true)」，`AGENTS.md` 的 `<!-- usage-spec -->` 块用 `npm run sync-usage-spec` 同步；README 工具表 `pretty_task_loop_create_event` 行补 `listen: true`，README 的 event loop 段落同步。
- 工具文字预算：`test/unit/tool-text.test.ts` 的 18,000 字符上限当时余量很小（改动前总约 17,969），为容纳 `listen` 参数，同时压缩了 `create_event` 的 `name` 与 `params` 描述（去掉 `in a few words the panel can show`、`(sorted keys)`、`no secrets` 等冗余措辞），`listen` 参数描述保持一句「Also start listening at create.」。

### 后果

常见用法从两次调用变成一次；`listening` 仍是持久化字段，重启恢复、独占源提示、引用计数都照旧。代价是 `create_event` 多一个参数和一段失败分支；loop 已建但监听失败时用户要按返回的 id 再调一次 `listen`。

与 #106（条件式自动监听）不冲突：这里只处理显式传参的建时监听，不做发现式或会话启动时的隐式自动监听。

### 测试

- `test/unit/source-commands.test.ts`：`create_event` 带 `listen: true` 后源的 `watch` 立即启动、返回文本为「Created and listening for event loop」、`listening` 为 true；不传 `listen` 保持原句与 `listening: false`；`source: "missing"` + `listen: true` 保留已建 loop、`listening: false` 并在文本里报 `listening failed`。
- `test/unit/tool-text.test.ts`：工具文字总量仍在 18,000 字符上限内。
- `test/unit/usage-spec.test.ts`：`USAGE_SPEC` 与 `AGENTS.md` 同步块一致。
