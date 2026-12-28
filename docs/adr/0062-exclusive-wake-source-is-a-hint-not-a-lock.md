# 0062 — 唤醒源的独占声明只做提示：可选 exclusive 字段，不设锁、不自动推断

## 状态

已接受（2026-12-28）

本文部分取代 ADR-0056（「不做独占/共享声明」→ 源可声明 `exclusive`，只提示不设锁；presence 形状与无锁行为不变）。实现工单 #89；机器级事件总线 #105 不在本文范围。
> 部分被 [ADR-0064](0064-machine-wide-wake-source-event-bus.md) 修订（2026-12-28）：`settings.wakeBus.enabled` 开启且经总线时，独占源由总线只接受第一个订阅会话认领并拒绝其他会话（`exclusive-claimed`）；关闭总线时仍是本文的非阻塞提示。

## 背景

ADR-0056 规定多会话各听各的、只留 presence、不设机器级锁。这对只读源（邮件、PR、轮询接口）是正确的：各自状态隔离、各自去重、各干各的活。但有一类源必须独占本机资源：绑定固定的本地监听端口、对端服务只允许一个会话/连接、锁住本机设备或文件。两个会话同时听这类源会实际抢端口、抢连接或互相踩文件，有的源报错，有的会静默把对方踢掉。ADR-0056 把「共享/独占冲突提示」列为延后票；本票只做非阻塞提示：让使用者看见「另一个会话已经在听这个独占源」，由使用者决定谁停，不硬锁、不静默挡掉监听。机器级事件总线另票（#105）。

关键判断：

- 只有源作者知道它是否独占：插件不能从 IP、端口或网络形状推断。普通出站轮询、WebSocket、IMAP 的客户端 IP 与本地端口通常每次连接都变（ephemeral），不该声明独占；绑定固定本地端口、外部单会话/单连接限制、本机设备/文件锁才声明。
- 声明是源契约的可选布尔字段，默认共享；不新增设置项或环境变量。
- 冲突只是提示：不拒绝 listen、不改 watch、不设锁文件或心跳、不改去重或状态隔离；presence 仍只记录「谁在听」，形状不变。

## 决策

### 契约与形状（shape/API）

- `src/sources/contract.ts` 的 `WakeSource` 增加可选 `readonly exclusive?: boolean`：作者声明 `true` = 独占，缺省或 `false` = 共享。不新增 `exclusiveReason` 字段，原因写 `describe` 就够（避免多一个没人读的形状）。
- `checkSourceShape` 对 `exclusive` 做类型校验：缺省或布尔通过，非布尔返回 `{ ok: false, reason: "source exclusive must be a boolean when present" }`；其余字段校验不变。
- 兼容：只加可选字段，`WAKE_SOURCE_API_VERSION` 保持 `1`；未声明 `exclusive` 的旧源行为逐字不变。公开类型随 `pi-pretty-task/wake-source`（`dist/sources/contract.d.ts`）自动带出。
- 运行时可见性数据：
  - `LoadedWakeSource` 增加 `readonly exclusive: boolean`（`source.exclusive === true`）。
  - `WakeSourceEntry` 与 `WakeSourceListing` 增加 `exclusive?: boolean`：只为声明了 `true` 的源写入，缺失表示共享（保持未声明源的现有输出不变）。
  - `PanelWakeSource` 增加 `exclusive: boolean` 与 `exclusiveNotice?: string`；共享源这两个字段不显示、输出不变。
- 不新增模型工具、设置项或环境变量；`USAGE_SPEC` 与 `PROMPT_TEXT_LIMIT` 不变（提示文本出现在工具结果与面板里，不进系统提示词）。

### Presence 与冲突判定

- `WakePresenceRecord` 形状不变：沿用 ADR-0056 / ADR-0059 的 `{ sessionId, pid, sourceId }`（params 实例另带既有 `params`）；不加 `exclusive` 字段、不加锁文件、不加心跳；写删时机与探活清理照 ADR-0056。
- 共享判定 helper 放 `src/sources/presence.ts`（纯函数，不写盘）：

  ```ts
  export function wakeExclusiveNotice(
    source: { readonly id: string; readonly exclusive?: boolean },
    listeners: readonly WakePresenceRecord[],
    sessionId: string,
  ): string | undefined;
  ```

  - `source.exclusive !== true` 时一律 `undefined`；`exclusive: false` 与缺省同义。
  - 从 `listeners` 过滤同 `sourceId`、`sessionId !== sessionId` 的记录，按 sessionId 去重排序；没有别的会话时 `undefined`。
  - 只认本地已加载源的声明，不读别的会话的源版本；不判断 IP、端口或网络，不看进程名或命令。
  - 别的会话记录若 pid 已死，由现有 `readWakePresence(..., { prune: true })` 清掉，不会触发提示。
- `EventRuntime` 增加 `wakeExclusiveNotice(scope, sourceId): Promise<string | undefined>`：从当前会话快照找已加载源 handle，非独占或未加载返回 `undefined`；用 `readWakePresence(agentDir, { prune: true })` 取 listeners；读 presence 出错（含权限或 IO）吞掉返回 `undefined`，绝不挡住 listen、不抛错。调用发生在 listen 之前或之后皆可（自己的记录按 sessionId 排除）。
- 同一个会话内多个 event loop 听同一源不触发提示（只看别的 sessionId）。只看 `sourceId` 相同，不比较文件路径或层级（同一 id 的优先级规则不变）。

### UI 与工具文案

- 共享的英文提示文案由 helper 生成，面板、listen 工具、后续测试命令共用同一句：
  - 单个其他会话：`exclusive wake source "<id>": another session is already listening (@abc123); listening is still allowed (not blocked)`
  - 多个其他会话：`exclusive wake source "<id>": other sessions are already listening (@abc123, @def456); listening is still allowed (not blocked)`

  会话 id 用前 6 位加 `@`（与面板现有 listener 显示一致，去重、按 id 排序）。
- 面板（`src/ui/panel/wake-sources.ts`）：
  - 声明独占的源行在状态后加 ` · exclusive`，例如 `presence [user] found · listening · exclusive · listeners ...`；未声明源的行逐字不变。
  - 有冲突时在该源行下方多一条 `theme.fg("warning", ...)` 的提示行，内容就是共享文案（前面缩进两空格）；不阻塞、不改 `listening` 状态字段、不删 listener 列表。
  - `wakeSourceAreaRows` 把每条提示行计入行数（`1 + 源数 + 有提示的源数`），`src/ui/panel/list-window.ts` 的高度预算因此照常扣除提示行；没有冲突源时行数不变。
- listen 路径（`pretty_task_loop_listen`，`src/tasks/loop/tools.ts`）：
  - 先算 `events.wakeExclusiveNotice(scope, sourceId)`，再照常执行 `events.listen`（不因提示拒绝或报错）；成功结果文本在现有 `Listening for event loop ...` 与 `describeLoop` 之后追加空行与 `Notice: <共享文案>`。没有冲突时输出逐字不变，`details` 不变。
- 测试路径（`/pretty-task-test-source`，#88 的独立设计）：
  - 使用与面板相同的共享读模型（ADR-0061 计划抽出的 `panelSourceFor.wakeSources()` 闭包）和同一个 helper；只读输出在有冲突时打印同一句 `Notice: <共享文案>`；`--listen <seconds>` 试跑启动前与结束报告也带同一句 warning。试跑不写 presence，不因提示拒绝试跑。命令本体已由 #88 落地，读模型与面板共用同一个 helper；`--listen` 启动前与结束报告也带同一句 warning，试跑不写 presence、不因提示拒绝。

## Considered Options

- **硬锁 / 机器级租约锁（弃）**：ADR-0056 已否决；多会话各听只读源是正常用法，锁要心跳清理且会挡掉正常监听；提示让用户决定即可。
- **第二个会话 listen 直接拒绝或静默跳过（弃）**：违反票面「不硬锁、不静默挡」，用户可能就是要临时切换或明知故犯；监听是否真失败由源的 watch 或端口错误自己暴露。
- **按 IP、端口或网络形状自动推断独占（弃）**：普通出站轮询、WebSocket、IMAP 的客户端 IP 与本地端口通常 ephemeral，推断会大量误报；只有源作者知道固定端口、外部单会话限制、本机设备或文件锁。
- **在 presence 记录里加 `exclusive` 字段（弃）**：声明已在本地加载的源上；加字段要改写入、解析和跨版本判断，而 presence 只需回答「谁在听」。旧会话未重载时以它自己加载的声明为准，重载即可恢复一致。
- **`exclusive` 写成对象或字符串带原因（弃）**：没有消费者读原因，`describe` 已可写清用途与约束；保持布尔最简单且易校验。
- **新增设置开关或环境变量（弃）**：十个环境变量已冻结，设置项也没有可调参数；是否独占是源的事实，不是用户偏好。
- **机器级事件总线一起做（不做，#105）**：独立票，和本提示无关。

## 后果

- 旧源零改动；共享源输出、面板行、listen 结果逐字不变。声明 `exclusive: true` 的源在面板多一个 `· exclusive` 标记；有别的会话在听时，面板多一条 warning 提示行，listen 成功文本和 `/pretty-task-test-source` 输出多一行 `Notice:`。
- 没有硬锁、没有心跳、没有新文件或状态版本；presence 形状和清理逻辑不变；多会话各听各的、各自去重与状态隔离照旧；用户仍可坚持在冲突时继续听。
- 面板行数预算随冲突提示行调整；共享源行不变，预览帧与截图不重出（除非未来预览夹具加入独占源）。
- 需要同步的文档：`GLOSSARY.md`（Wake source 与 Listening 条目补 `exclusive` 声明与提示语义）、`README.md`（唤醒源小节与事件 loop 小节补可选 `exclusive`、不设锁、提示所在）、`skills/pretty-task-sources/SKILL.md`（契约加 `exclusive?: boolean`，列明何时该声明与不该声明、禁止按 IP 或端口推断、面板 listen 与测试提示、presence 不变）、ADR-0056 状态注记与文档索引页新增本 ADR 行。
- 测试计划（实现时做）：
  - `test/unit/wake-sources-contract.test.ts`：`exclusive` 缺省、`true`、`false` 通过；字符串、数字、`null`、对象被 `checkSourceShape` 拒绝并给原因；旧形状无 `exclusive` 仍通过。
  - `test/unit/wake-sources.test.ts` 或 loader 用例：工厂返回 `exclusive: true` 进 `LoadedWakeSource.exclusive` 与 snapshot entry（`exclusive: true`）；`false` 或缺省不写字段且 `LoadedWakeSource.exclusive === false`；真实 `.ts` 源携带该字段正常加载。
  - `test/unit/event-runtime-wake-sources.test.ts`：`wakeSources` 的 listing 带或不带 `exclusive` 与现有 listeners 形状；`wakeExclusiveNotice` 对其他会话返回共享文案，只含本会话、无监听或共享源返回 `undefined`，死 pid 记录被清理不触发，读 presence 出错时返回 `undefined`；`listen` 仍成功并写 presence。
  - 面板：`test/unit/tasks-panel.test.ts` 独占源行含 `· exclusive`，有冲突时出现共享文案 warning 行，`wakeSourceAreaRows` 多算一行；无冲突共享源帧与现有断言不变。
  - listen 工具：`test/unit/source-commands.test.ts` 断言冲突时结果含 `Notice: ...` 且 loop 仍 `listening`、返回正常；无冲突时结果不变。
  - 集成：`test/integration/tasks-command.test.ts` 用真实 `.ts` 独占源加另一个 live pid 的 presence 打开面板看到提示，dead pid 的 presence 被清理且无提示；`/pretty-task-test-source` 落地后补只读与 `--listen` 两条用例。
- 实现改动面：`src/sources/contract.ts`、`src/sources/loader.ts`、`src/sources/handle.ts`、`src/sources/presence.ts`、`src/tasks/loop/event-runtime.ts`、`src/tasks/loop/tools.ts`、`src/ui/panel/model.ts`、`src/ui/tasks-command.ts`、`src/ui/wake-source-view.ts`、`src/ui/source-commands.ts`、`src/ui/panel/wake-sources.ts`、`src/ui/panel/list-window.ts`（仅计数经 `wakeSourceAreaRows`）；无新增文件。

## 相关

- [ADR-0056](0056-wake-sources-are-zero-import-factories.md)（部分被本文取代：不做独占/共享声明 → 源可声明 `exclusive`，只提示不设锁，presence 形状不变）
- [ADR-0057](0057-wake-sources-are-typescript-workspaces.md)（`.ts` 工作区与公开类型入口）
- [ADR-0058](0058-wake-event-payload-and-detail-fetch.md)（源契约可选字段的兼容加法）
- 工单 #89（本票）、#88（`/pretty-task-test-source`，共用 helper）、#105（机器级事件总线，独立票）
