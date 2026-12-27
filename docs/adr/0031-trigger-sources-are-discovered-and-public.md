# 0031 — 触发源从约定目录自动发现，并把它的接口作为公开 API 冻结

## 状态

已接受（2026-12-01）

部分被 [ADR-0056](0056-wake-sources-are-zero-import-factories.md) 取代（2026-12-27）：公开子路径 `pi-pretty-task/sources`、`TriggerSource` / `TriggerSignal` / `pollSource` 与 `loopId` 取消，源改为零 import 的 `ctx` 工厂；`lastSignalKey` 去重改为 200 key 窗口；项目级源要显式信任，同 id 优先级改为内置 > 用户级 > 项目级。目录两层、失败隔离与可见清单仍有效。

## 背景

#60 要让一个外部事件（GitHub issue、邮件、别人投放进目录的文件）触发一个**已经存在**的 loop，而不是再造一套调度。设计过程中又追加了三条要求，彼此拉扯：

- 这个接口未来**对外开放**：使用者可以 `import { … } from "pi-pretty-task/sources"` 自己写一个 source。既然有人会依赖它，形状在发布那一刻就固定了，之后只能加可选成员。
- **不写配置 JSON**：插件应当自己找到实现，而不是让用户在 `pretty-task.json` 里逐个登记 source 的模块路径。
- 零配置不等于零凭据：IMAP 的 host、账号、密码总得有个地方放。

而 `pretty-task.json` 的顶层只接受 `"settings"` 与 `"templates"` 两个键，出现第三个键会让整个扩展加载失败（ADR-0029）。把 `sources` 塞进配置文件，等于每加一种 source 都要先改那条规则；而把 `host`/`password` 这类字段塞进 `settings`，则会让插件为每一家服务的私有配置开一个已知键——这正是 ADR-0029 想避免的方向。

## 决策

### 一、公开面是一个子路径，只导出三个名字

`package.json` 增加一条子路径导出：

```json
"./sources": {
  "types": "./dist/tasks/loop/sources/index.d.ts",
  "import": "./dist/tasks/loop/sources/index.js"
}
```

`sources/index.ts` 只导出 `TriggerSource`、`TriggerSignal` 与 `pollSource`。`LoopTasks`、`LoopFire`、`TaskScope`、`LoopTaskView` 一律不从这个子路径出去：一旦它们进了公开面，内部类型改一个字段就成了破坏性变更。

代价写在明处：`exports` 指向 `dist/`，所以第三方 `import` 拿到的是构建产物。包发布前必须 `npm run build`（`files` 已包含 `dist`）。本地开发要引用源码，走相对路径 `src/tasks/loop/sources/index.ts`，不走包名。

### 二、接口只有两个方法，信号自足

```ts
export interface TriggerSignal {
  readonly loopId: string;
  readonly key: string;
  readonly at: number;
}

export interface TriggerSource {
  readonly id: string;
  watch(emit: (signal: TriggerSignal) => void): void;
  stop(): void;
}
```

`TriggerSignal` 只有三个标量字段，不引用任何内部类型——这是它能被冻结的前提。source 不需要知道 loop 长什么样、fire 号是多少、会话在哪。

这里用的是接口 + 工厂，而不是子类继承：`Recurrence` 与 `parseSchedule`（`src/tasks/loop/schedule.ts`）已经是同一个形状，轮询类 source 的骨架抽成 `pollSource(id, tick, intervalMs)` 就够，不必给使用者一个基类去继承。

三条随发布一起冻结的契约：

- `watch` / `stop` 的签名不变，能力之后只能以可选成员增加（例如 `describe?(): string`）。
- `key` 的语义：**同一条外部事件永远产出同一个 key，不同事件永远产出不同的 key**。去重完全押在它身上——key 写错要么把事件吞掉，要么一封邮件触发 N 次。
- `stop()` 幂等，且调用之后到达的 `emit` 必须被忽略。`session_shutdown` 可能与一次 tick 撞上，任何一边等待另一边都会把会话关不掉。

### 三、约定目录两层，加载即注册

```
$PI_CODING_AGENT_DIR/pretty-task/sources/*.mjs      用户级（默认 ~/.pi/agent/pretty-task/sources/）
<project>/.pi/pretty-task/sources/*.mjs             项目级
```

`session_start` 扫这两层，逐文件 `import()`。每个文件的 `export default` 可以是：

- 一个 `TriggerSource` 对象；
- 或者一个工厂 `(ctx) => TriggerSource`，`ctx` 只给 `now()`、`log()`、`notify()`——不给 store、不给会话、不给任务的增删能力。source 只报告“发生了”，不做决定。

校验只看形状：`typeof watch === "function" && typeof stop === "function"`，不合格的文件跳过并记一条原因。同一个 `id` 出现在两处时，先加载的赢（用户级先于项目级），后一个被跳过并通知——不静默覆盖，否则“我改了却没生效”会变成一次排查。

配置跟着 source 走：`mail.mjs` 旁边放 `mail.config.json`，由它自己读取。插件因此永远不需要知道 `host`、`folder`、`password` 这些字段，也就不用为它们维护已知键清单。

### 四、失败隔离与可见清单

- 单个文件 `import()` 失败（语法错误、缺依赖）：只禁用它，主扩展照常启动，并给一条通知。
- `watch()` 抛错或返回一个永不结束的 promise：包住，不让它传导到 pump。
- `stop()` 不无限期 await：超时就放弃并记录，关机流程不等人。

自动发现的代价是插件**静态**不知道有哪些 source，因此 `trigger.source` 里的 id 拼错只能在运行期暴露。对策有两条，缺一不可：

- 扫描完成后校验所有 loop 的 `trigger.source`，指到不存在的 id 就通知，并在面板上标红，而不是等它永不触发。
- 提供一个看得见的清单：`/tasks` 的配置视图列出“已发现 / 已跳过（原因）/ 加载失败”。没有这个清单，自动发现就是黑盒。

### 五、触发走 `arm()` → 既有 `pump()`

source 的 `emit` 落到 `LoopTasks.arm({ id, key })`：`key` 等于 `record.lastSignalKey` 就丢弃；否则先把 `lastSignalKey` 落盘，再把 `nextFireAt` 提到 `max(now, lastFireAt + MIN_FIRE_GAP_MS)`，最后调既有的 `pump(now)`。

不在 `fireNow` 上开第二个入口，也不新起一条触发路径：`pump` 已经处理了到期判定、跳过、`inFlight` 串行与 fire 记账（ADR-0015、ADR-0030）。source 只改“什么时候该看”，不参与“怎么看”。

先落盘 `lastSignalKey` 再改 `nextFireAt`：顺序反了，崩溃窗口里同一条事件会被重放一次。

## 后果

- 私有凭据留在 source 自己的文件里，插件不持有、不校验、不记日志。
- 公开面小到可以冻结：三个名字、两个方法、三个标量字段。
- 目录约定本身成了隐式契约，必须写进 README 与 `GLOSSARY.md`，并且随面板清单一起可见。
- 使用者至少要写一个 `.mjs`，纯 JSON 无法接入新 source；这是用“零配置”换来的成本，接受。
- 不做 npm 包前缀扫描（`pi-pretty-task-source-*`）：装包仍然要改 `settings.json`，还多一层“谁是权威”的身份问题。
- v0.1 不递归子目录、不热重载文件、不允许多个 source 声明同一个 `id` 去竞争。

## 相关

- #60（实现票）
- ADR-0029（`pretty-task.json` 只允许 `settings` 与 `templates` 两个顶层键，未知键直接失效）
- ADR-0015（一个 loop 上一次尚未结束的 fire 会让下一次记 `skipped`）
- ADR-0030（`pump` 的批量与 `inFlight` 串行语义）
