# 0060 — 唤醒源的 watch 收一个可选的 AbortSignal

## 状态

已接受（2026-12-28）

落地 ADR-0056 延后的 `watch(emit, signal)` 的 AbortSignal（#87）；源契约其余部分与 ADR-0056、ADR-0057 不变。

## 背景

ADR-0056 第一版只靠幂等 `stop()` 结束一个唤醒源。`watch(emit)` 启动的异步工作（长轮询、WebSocket、SDK 订阅、自己起的定时器）在停止时只能等 `stop()` 里手写清理：每个源都要自己建 `AbortController` 再记得在 `stop()` 里 abort，漏一处就会在 unlisten、reload 或会话退出后留下活的连接或请求。reload 的场景更明显：新源先加载并校验，通过后才 `stop()` 旧源（ADR-0056），旧源的 in-flight 请求若不随 signal 取消，会和新的源抢同一个连接或游标。

Node 与 Web 生态的取消约定是 `AbortSignal`：`fetch`、SDK 请求和事件监听都收它。接口把 signal 交给源，源就不必维护自己的一套取消管线。

## 决策

### 契约

`src/sources/contract.ts` 的 `WakeSource` 把 `watch` 改成可选第二参数：

```ts
export interface WakeSource {
  readonly id: string;
  readonly describe?: string;
  readonly apiVersion?: number;
  /** 停止时由插件 abort；源可用它取消 in-flight 异步工作，仍必须实现幂等 stop()。 */
  watch(emit: WakeEmit, signal?: AbortSignal): void | Promise<void>;
  stop(): void | Promise<void>;
}
```

- `AbortSignal` 是 Node 内置全局类型（支持的 Node >= 22.19 自带），不用 import，`contract.ts` 保持纯函数。
- 类型上可选、运行期总传：旧源 `watch(emit)` 仍然满足 `WakeSource`，`checkSourceShape` 不检查参数个数，加载与校验逻辑不变。新源总是收到一个 `AbortSignal`。
- 插件不把 signal 挂到 `ctx`：signal 的生命周期属于一次 `watch` 启动，`ctx` 属于整个加载（定时器、state）。放 `ctx` 上会让源在 watch 之外拿到占位或已中止的信号，而第二参数可以直接转发给 `fetch(..., { signal })` 或 SDK，符合 Web 平台惯例。

### 运行时

- `LoadedWakeSource`（`src/sources/handle.ts`）每次 `start()` 建一个 `AbortController`，把 `controller.signal` 传给 `watch(emit, signal)`；一个 handle 只 start 一次，signal 的生命周期就是这次 watch。
- `stop()` 仍是唯一的停止入口，顺序固定：置 stopped（迟到的 emit 立刻丢弃）→ `controller.abort()` → 清 `ctx.poll` 定时器 → 调源自己的 `stop()`（幂等）→ 关闭 ctx 并 flush state。
- abort 不替代 `stop()`：每次停止都仍调用源的 `stop()`，源仍需靠幂等的 `stop()` 做最后一轮清理（取消订阅、落盘游标、放掉句柄）。
- 四条停止路径都落在 `LoadedWakeSource.stop()` 这一个收敛点，不单独加 abort 调用：
  - 最后一个 loop `unlisten`：`src/tasks/loop/event-runtime.ts:622`
  - reload 换掉变化的源或移除源：`src/tasks/loop/event-runtime.ts:434`、`:457`、`:462`
  - 会话退出与 `/reload`：`eventRuntime.shutdown()`（`src/tasks/loop/event-runtime.ts:536`，由 `src/index.ts:822` 的 `session_shutdown` 调用）
  - 测试/调用方直接 `stop()` 与 `stopWakeSources()`（`src/sources/loader.ts:149`）
- `discard()`（加载时丢弃没 start 过的重复 handle）不建也不 abort controller：它从没调过 `watch`，没有 signal 交出去。
- abort 之后 in-flight `watch` 返回的 promise 拒绝（例如 `fetch` 抛 `AbortError`）视为取消，不再记 `watch failed` 日志；停止前的抛错/拒绝照旧记 `watch failed`。判据只看 handle 是否已经 stopped，不解析错误名或类型（各 SDK 的取消错误形状不统一）。`stop()` 不等待 watch promise settle，避免被不配合的源挂住。
- 兼容：忽略第二参数的旧源行为与今天完全一致；`WAKE_SOURCE_API_VERSION` 保持 `1`。ADR-0056 的兼容规则是「只加可选字段、只往 ctx 加可选成员，不改已有语义；破坏性改动走 v2」——这次是可选新增，旧源零改动，新源不需要按版本分支（运行时总会传 signal）；破坏性变化时才升 v2。

## Considered Options

- **把 signal 放到 `ctx`（弃）**：生命周期和 `ctx` 不一致（每次 watch 一个 controller，`ctx` 跨整个加载），且在 watch 外拿到信号只会误导；第二参数可以直传 SDK。
- **升 `apiVersion` 到 2 并要求源声明（弃）**：本次是兼容新增，不破旧源；升版本只会让旧源多一层拒绝风险。
- **用 abort 取代 `stop()`（弃）**：abort 只是取消通知，不保证源释放句柄或落盘游标；`stop()` 仍需调用且幂等。
- **要求 `watch` 用返回值/promise 清理（弃）**：现有契约允许同步 `watch`，很多源由事件监听驱动；改返回值语义会破旧源，abort 是平台标准做法。
- **不提供 signal，让每个源自己建 AbortController（保持 ADR-0056 第一版，弃）**：每个源重复实现取消管线，容易漏接线导致连接泄漏或 reload 竞态。

## 后果

- 源作者可以写 `watch(emit, signal)`，把 signal 交给 `fetch`/SDK，或监听 `"abort"`；仍需实现幂等 `stop()`。
- 最后 unlisten、reload、会话退出都会先 abort 再 stop；`event-runtime` 的调用点不用改，实现只在 `LoadedWakeSource`。
- 旧 `.ts` 源零改动；类型与校验不变；API 版本、`ctx`、设置和环境变量均不变。
- abort 之后 watch promise 的拒绝不再写 `watch failed`；停止前的源错误仍会记日志。

## 测试计划

- `test/unit/wake-sources.test.ts`：
  - `start()` 时 `watch` 收到第二参数且 `signal.aborted === false`；`stop()` 后 `aborted === true`、abort 监听器执行，且源自己的 `stop()` 仍被调用一次（重复 `stop()` 只 call 一次）。
  - abort 发生在源 `stop()` 之前（记录顺序）。
  - `watch(emit)` 单参旧源仍通过加载、emit 与 `stop()`。
  - abort 后 watch promise 拒绝不写 `watch failed`，abort 前抛错/拒绝仍写；`stop()` 不被不 settle 的 watch 挂住。
  - `discard()` 的重复 handle 不调用 `watch`、不产生 abort。
  - reload 换新 handle 时新 signal 未中止（旧 handle 的 signal 已中止）。
- `test/unit/event-runtime-wake-sources.test.ts`：三个运行时路径各断言 signal.aborted——最后一个 loop `unlisten`；reload 换掉变化源/移除源；`shutdown()`。还有：仍有 loop 在听时 unlisten 不 abort。
- `test/unit/wake-sources-contract.test.ts`：`watch(emit)` 与 `watch(emit, signal)` 都满足 `WakeSource`；`checkSourceShape` 对两种 arity 都通过。
- 不新增子进程或集成用例；跑 `npm run verify`（check、lint、test、preview:check 不涉及面板变化）。

## 文档计划

- `skills/pretty-task-sources/SKILL.md`：契约说明改成 `watch(emit, signal)`；写清 signal 在最后 unlisten / reload / 会话退出时 abort，源仍要写幂等 `stop()`；示例（邮件源）用第二参数直传 `fetch`，删掉自建 `inflight` AbortController 的样板。
- `GLOSSARY.md` **Wake source** 条目：`watch(emit)` 改为 `watch(emit, signal)`，补一句 signal 可选、停止时由插件 abort、`stop()` 仍幂等。
- `README.md`：唤醒源概述的 ADR 链接补上 ADR-0060（README 不是 changelog，只加链接与一句可取消）。
- `docs/adr/0056-wake-sources-are-zero-import-factories.md`：状态处注一句延后的 AbortSignal 已由 ADR-0060 落地；历史条目本身不改写。
- `.llm-wiki/wiki/syntheses/pi-pretty-task-文档索引.md`：ADR 表追加 0060 一行。
- 面板无变化，不重生成 `docs/preview-frames.txt` 或截图。

## 相关

- ADR-0056（延后项与源契约；兼容规则）
- ADR-0057（TypeScript 工作区与 `pi-pretty-task/wake-source` 类型）
- ADR-0046（`/reload` 交接；reload 时先加载新源再 stop 旧源）
- #87（本票），#60（第一版实现票）
