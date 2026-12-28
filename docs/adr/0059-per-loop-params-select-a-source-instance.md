# 0059 — 按 loop 参数选出一个源实例：`(sourceId, canonical params)` 各有工厂调用、watch 与状态，去重仍按 loop

## 状态

已接受（2026-12-28）

实现 #86，补上 ADR-0056 的延后项「按 loop 透传 `params`」的最终形态。部分修订 ADR-0056 的两条前提：「同会话同源只有一个 `watch()`」与「`ctx.state` 只按 `(sessionId, sourceId)` 隔离」；`ctx` 增加可选成员 `params`，不升 `WAKE_SOURCE_API_VERSION`。

## 背景

ADR-0056 第一版按源 id 共享一个 `watch()`：同一会话里所有监听同一 `id` 的 event loop 共用一次工厂调用、一次 `watch()` 和一份状态。这挡住了真实用法：同一份 GitHub PR 源要监听两个仓库、同一份飞书源要监听两个群时，只能复制源文件或改 `id`。

把各 loop 的 `params` 塞进共享 `watch()` 会打架：一个源实例只能有一份配置、一个游标、一个连接。因此按 loop 传来的参数必须决定「用哪一个源实例」，而不是给共享实例加过滤器。

## 决策

### 记录与工具

- `EventLoopTask` 增加可选字段 `params?: Record<string, unknown>`（顶层 JSON 对象，只有 `event-loop` 有）；缺省表示无参数实例，旧记录照读。`trigger` 仍是 `{ source }`，不把 `params` 塞进 `trigger`。
- 落盘的 `params` 是规范化后的对象（见下节）：键按递归字典序排序，同义参数只有一种存储形状。
- `pretty_task_loop_create_event` 增加可选 `params`（JSON 对象）；在 `createEvent` 里校验与规范化，错误按现有 `LoopInputError` 教学文案抛出（说明哪一类值不行、上限多少）。
- `params` 创建后不可改：`pretty_task_loop_update` 不改 `source` 也不改 `params`；换参数等于删掉重建 loop（与换 source 相同）。
- `loop_list` / 详情输出在事件 loop 上带 `params`（仅存在时）；面板 event loop 行与详情同样显示，格式与 `source` 并列。`describeLoop` 增一行 `params: <canonical JSON>`（仅存在时）。
- `eventLoopKind.decode`：`params` 缺省照旧；存在时必须是普通对象（非数组、非 null）且值是纯 JSON，规范化后存回；不合法按现有损坏规则返回 `undefined` 拒绝该记录。

### 参数校验与规范化

- 顶层必须是一个普通对象 `{ … }`；值只允许 JSON 能原样表示的类型：`null`、布尔、有限数字、字符串、数组、普通对象。拒绝 `undefined`、函数、symbol、bigint、`NaN` / `Infinity`、类实例（`Date` / `Map` / `Set` 等）与循环引用。
- 规范化 `canonicalWakeParams(params)`：对象键按代码单元排序后递归序列化成无空白的 JSON；数组保持顺序；标量按 `JSON.stringify` 的编码。比较与身份都用这个规范字符串。
- 无参数与 `params: {}` 是两种不同身份：字段缺省是无参数实例（保留旧身份与旧 state 路径）；显式给出对象（哪怕空对象）是参数实例，规范化串为 `{}`。规则统一，不设空对象折叠特例。
- 上限：规范化 JSON 的 UTF-8 字节数不超过 4096（`WAKE_SOURCE_PARAMS_MAX_BYTES = 4096`）；超出时 `create_event` 直接拒绝并说明上限。params 随 loop 记录落盘，必须有界。
- 凭据不进 params：params 会原样写进任务记录、被 `loop_list` 与面板显示、写进 presence；插件不做密钥检测也无法可靠检测。约定只放非机密选择项（仓库、群 id、查询、路径等）；令牌、密码、cookie 仍放环境变量或源文件旁的 `ctx.dir`（按 ADR-0056 / ADR-0057 的凭据边界）。这条写进 README 与随包技能，测试不需要也不能靠代码拦。

### 源实例、工厂调用与生命周期

- 实例身份是 `(sourceId, canonical params)`；无参数身份仍是裸 `sourceId`（与今天的 watch 表键一致）。`(sourceId, canonical params)` 完全相同的一组 loop 共享一个实例；参数不同就是不同实例，互不共享游标、轮询或 watch。
- 发现阶段不变：`loadWakeSources` 对每个源文件仍调一次工厂，`ctx.params === undefined`，用来取得 `id`、`describe` 并过 `checkSourceShape`；这一次调用兼任无参数实例。loader 在快照里保留该模块的工厂函数与 file / hash / layer，供后续按参数创建实例。
- 参数实例按需创建：某个带 `params` 的 loop 第一次 `listen`（或启动恢复、或 reload 重建）时，用同一工厂再调一次，传入独立的 `WakeSourceContextController`，`ctx.params` 是深冻结的规范化参数对象。每个不同的 `(sourceId, canonical params)` 每会话恰好一个实例：一次工厂调用、一个 `ctx`（自己的 poll 定时器、log、notify、state）、一次 `watch()`、一次 `stop()`、一条 presence。
- 实例的工厂返回值同样过 `checkSourceShape`，且返回的 `id` 必须等于发现阶段的 `sourceId`——params 选配置，不改源 id；不一致或工厂抛错即实例启动失败，错误说明来源与实例。`listen` 失败时 loop 保持 `listening: false`，不留 presence、不留半启动的 watch（先建实例再落监听意图，失败回滚）。恢复阶段失败只记日志并保留监听意图，等下次 reload 或重启重试。
- 工厂必须同步、无 I/O（ADR-0056 已有约束），所以同一文件按实例多次调工厂是安全的；副作用全在 `watch()` 里，且 `ctx.log` / `ctx.notify` / `ctx.poll` / `ctx.state` 在工厂阶段仍抛错。
- `ctx.params`：`WakeSourceContext` 增加可选成员 `readonly params?: Readonly<Record<string, unknown>>`。有参数实例是深冻结的规范化对象；无参数实例是 `undefined`。旧源不读它也能照常运行，读到 `params` 的源据此配置 `watch()`。
- 监听引用计数按实例：每会话的 watch 表按实例键索引（无参数键是 `sourceId`，带参数键区分实例，如 `sourceId\u0000<canonical JSON>`）；`loopIds` 集合按实例记订阅者。某实例第一个监听者让它 `watch()` 并写 presence，`unlisten` / loop 结束 / 删除只移出该 loop，最后一个监听者离开才 `stop()` 该实例；同一源的其他参数实例不受影响。`listen` 幂等不变。
- presence 按实例：无参数记录与文件名保持旧形状 `(sourceId, sessionId)`；参数实例记录带规范化 `params`、文件名按实例身份派生（加参数哈希后缀）。旧 presence 文件没有 `params`，按无参数实例读；pid 探活与清理不变。面板按 sourceId 归组显示监听者时，带参数实例要能分辨（显示 params）。

### 状态隔离键

- `ctx.state` 的落盘文件：无参数实例保持旧路径 `sources/<safeSegment(sourceId)>.json`，旧游标原样续用；参数实例是 `sources/<safeSegment(sourceId)>.<sha256(canonicalParams) 小写 hex>.json`。`safeSegment` 已把 `.` 编成 `%2E`，旧文件名与参数文件名不会撞。
- 概念上的隔离键：有参数是 `(sessionId, sourceId, canonicalParams)`，无参数是 `(sessionId, sourceId)`。原子写、`.prev` 回退、损坏回退行为不变。
- 同参数不同键序得到同一个规范化串，因此共用同一个实例与同一份 state；不同参数各自一份，互不可见。

### 事件投递、去重与唤醒文本

- 实例的 `watch(emit)` 把事件按实例键入队；dispatch 只投给订阅这个实例、仍在监听的 loop，投递前校验 loop 记录里的规范化 params 与实例一致。
- 去重仍按 loop 各自独立：`dedupeWindow`（200 key 环）存在每条 event-loop 记录里；同一事件到达共享同一实例的两个 loop，各自收一次、各自去重。实例级不做去重。
- 忙时挂起合并、30 秒地板、每 loop 的 `pendingWakeKeys` / `pendingWakeCount` 与补发定时器照旧，键仍是 loop。
- 唤醒文本不变：`wake event: <source> · key <id>`（合并时 `keys k1, k2, k3 (+N more)`），不拼 params，也不拼 payload。params 是订阅配置，loop 自己的 prompt 才是给模型的指令；外部正文另走 #85 的边界标签方案。

### 重载

- `/reload` 与 `/pretty-task-reload-sources` 的扫描、校验、冲突与信任流程不变；按实例处理活动 watch：
  - 未变的源：复用基础句柄与所有参数实例，不重调工厂。
  - 变化的源：新基础句柄加载成功后，对每个活动实例用新工厂按其 params 各调一次，沿用原实例的 state store（先移旧、再 `reloadState`、再启动新 watch，与现顺序一致），然后停旧实例；某个实例的新工厂失败时，只保留该实例的旧句柄并把它的实例标签记进 `kept`（log / notify 原因），其余实例照常换新。
  - 删除的源：停掉它的所有实例，按实例删除 presence。
- `SourceReloadReport.listening` 列出活动实例标签：无参数仍是裸 `sourceId`，参数实例必须带上可分辨的规范化 params（格式可读即可，测试锁住「两个同 id 不同参数的实例都出现且可分辨」）。
- 基础源文件加载失败时全部旧实例保留，行为与今天一致。

### 兼容性

- `WAKE_SOURCE_API_VERSION` 保持 1。改动全是可选加法：`WakeSourceContext.params?` 可选成员、`create_event` 可选参数、记录可选字段、presence 可选字段、state 文件新命名；破坏性改动仍按 ADR-0056 走 v2。
- 旧源（不读 `ctx.params`）照常加载与运行；旧 event loop（无 params）走无参数实例：watch 表键、state 路径、presence 路径、唤醒文本都与今天一致。
- 旧 presence 记录与旧 state 文件无需迁移；新代码读旧记录按无参数处理。
- 同一源加参数不需要改 `id`，也不需要复制源文件。

## Considered Options

- **一个源一个共享 `watch()`，把各 loop 的 params 传进去（弃）**：一个 `watch()` 只能有一套配置、一个游标、一个连接，多组参数打架。
- **按 `(sourceId, canonical params)` 分源实例（采纳）**：只有配置完全相同的 loop 才共享实例、watch 与 state；不同配置各自独立，这是「同一脚本多配置」的最小单位。
- **按 loop 分实例（按 loopId，弃）**：两个 loop 想看同一个仓库会各起一份 watch / 轮询 / 连接，白耗配额，状态和游标也重复。
- **不同配置复制源文件、写不同 `id`（仍可用，但不要求）**：复制代码、改文件名；params 让同一份脚本直接多配置。
- **分成「共享实例 + 每 loop 过滤」（弃）**：源仍需看到过滤条件，等于每实例一套参数；共享连接省不了多少，反而把游标隔离搞乱。
- **把凭据放进 params（弃）**：params 落盘且会被 `loop_list`、面板、presence 打印；凭据留在环境变量或 `ctx.dir`。
- **把 params 拼进唤醒文本 / 当 payload（不做）**：唤醒文本保持纯数据最小行；params 是订阅配置，外部正文走 #85。
- **升 `apiVersion` 到 2（不做）**：只有可选成员与可选参数；破坏性改动才升 v2。

## 后果

- 实现面：`src/sources/contract.ts`（`WakeSourceContext.params?` 与 JSDoc）、`src/sources/` 新增纯规范化/实例身份 helper（校验 + 排序键规范化 + 实例键 + 哈希）、`src/sources/state.ts`（实例状态路径）、`src/sources/presence.ts`（按实例记录与路径）、`src/sources/loader.ts`（快照保留工厂；按参数建实例的入口）、`src/tasks/loop/event-runtime.ts`（watch 表按实例、实例工厂调用、引用计数、presence、重载）、`src/tasks/base/task.ts`（`EventLoopTask.params?`）、`src/tasks/loop/kind.ts`（decode）、`src/tasks/loop/loop-tasks.ts`（`createEvent` 输入/记录）、`src/tasks/loop/tools.ts`（`create_event` 的 `params` 描述、`loop_list`、`describeLoop`）、面板 source 监听显示。
- 工具文本增量：`create_event` 多一个可选参数描述。实现后用 `npm run build` + `node scripts/tool-text.mjs` 实测 schema+spec 总量，仍须在 18,000 字符上限内（`tool-text.test.ts` 护栏）；若超先精简描述，不改上限除非有实测理由。
- 文档：README 的 event loop 小节与工具表 `pretty_task_loop_create_event` 行、随包技能 `skills/pretty-task-sources/SKILL.md`（`ctx.params`、状态隔离键、凭据边界、双仓库示例）、`contract.ts` JSDoc、`GLOSSARY.md`（Wake source、新词 Wake source instance、Listening、Event loop task）、面板文字变动时重新生成 `docs/preview-frames.txt`（`node scripts/preview/check-frames.mjs --write` 后 `npm run preview`）。
- 用户可见能力，按 AGENTS.md 的版本与发布规则随实现落地（本 ADR 只定设计与实现/测试/文档清单，不写 src）。

## 实现者必须测试与文档化的清单

### 测试

- 规范化与校验：`{a:1,b:2}` 与 `{b:2,a:1}` 规范化相同；嵌套对象键排序、数组保序；标量类型区分；拒绝 null / 数组 / 字符串 / 数字等非对象顶层；拒绝 `undefined`、函数、bigint、`NaN`、`Infinity`、类实例与循环引用；超过 4096 字节拒绝并给出教学错误；落盘的是规范化对象；显式 `{}` 是无参数之外的独立实例，字段缺省才是无参数身份。
- 记录与解码：`create_event` 不带 params 时记录无 `params` 字段、行为与旧版一致；带 params 时规范化落盘；`decode` 接受合法对象、拒绝数组/null/非 JSON 值；旧记录照读；`loop_list` 与 `describeLoop` 带出 params。
- 实例与工厂：同 source 不同 params 的两个 loop 各自两次工厂调用，各自 `ctx.params` 是冻结的规范化对象（写它不生效/抛错），无参数实例 `ctx.params === undefined`；同 params 不同键序只建一个实例、调一次工厂；工厂阶段 `ctx.log/notify/poll/state` 仍抛错。
- 状态隔离：无参数 state 文件路径与今天逐字一致，旧游标可续用；参数实例路径含 sha256 后缀；不同参数实例互不可见；同参数异键序同一文件；`(sessionId, sourceId, params)` 跨会话隔离；重启后各自续读；`.prev` 回退照旧。
- 监听与引用计数：实例第一个 listener 启动 watch；同实例第二个 loop `listen` 不重复调 `watch()`；一个 `unlisten` 不停止 watch，最后一个才停且只停该实例；幂等 `listen`；loop 结束/过期/删除只清自己的订阅与 presence；实例工厂失败时 `listen` 报错且 loop 仍 `listening: false`、无 presence、无残留 watch。
- 事件路由与去重：实例 A 的事件不投给同 source 但参数不同的实例 B 或无参数实例的 loop；共享同实例的两个 loop 各自收到、各自用自己记录的 200 key 环去重；忙时挂起合并、30 秒地板、补发仍按 loop；唤醒文本格式不变（不含 params / payload）。
- presence：无参数路径与旧记录形状不变；参数实例有独立文件与记录（带 params）；旧记录按无参数读；多个实例同 source 同会话各自写删；死 pid 清理照旧；面板来源区能分辨同 source 不同参数的监听者。
- 重载：未变源不重调工厂；变化源按活动实例逐个用新工厂重建并保留 loopIds 与 state；某实例工厂失败只保留该实例旧句柄并进 `kept`，其他实例换新；删除源停掉所有实例并删各自 presence；报告 `listening` 列出可分辨的实例标签。
- 兼容：现有 wake source / event loop 测试全部保持绿；`WAKE_SOURCE_API_VERSION` 仍为 1；不读 `ctx.params` 的旧源在有无 params 的 loop 下都能跑。
- 测试按仓库约定用临时目录与假定时器/测试接缝，不靠 sleep 拉长等待。

### 文档

- README：event loop 小节说明同一源可按 loop 传非机密 `params`（不同参数各自 watch/状态），工具表 `pretty_task_loop_create_event` 行加上 `params`，给出不带凭据的示例；面板文字变了就重新生成预览金样。
- `skills/pretty-task-sources/SKILL.md`：`ctx` 表加 `ctx.params`（对象或 `undefined`，工厂阶段可读、深冻结）；说明同一 `id` 不同参数是独立实例、状态隔离键为 `(sessionId, sourceId, params)`（无参数仍是旧键）；把「凭据不进 params」写进易错点；补一个同源双仓库（params 选仓库）的示例。
- `src/sources/contract.ts` JSDoc：更新 `ctx` 成员表与状态隔离说明，写明工厂按不同 params 各调一次、params 仅非机密 JSON。
- `GLOSSARY.md`：更新 Wake source（`ctx.params`、按参数分实例）、Listening（按实例引用计数）、Event loop task（记录可选 `params`），新增 Wake source instance 词条。
- 工具文字按 AGENTS.md「Tool text」三处归属写：工具描述说做什么，参数描述说 `params` 的含义/取值/限制（普通 JSON 对象、上限、非机密），usage spec 不新增重复规则（除非需要跨工具说明）；跑 `npm run build` + `node scripts/tool-text.mjs` 核对 18,000 上限，`test/unit/tool-text.test.ts` 与 `test/unit/usage-spec.test.ts` 保持绿。

## 相关

- ADR-0056（延后项「按 loop 透传 params」由本文定稿；`ctx.state` 隔离键从 `(sessionId, sourceId)` 扩为含实例身份）
- ADR-0057（TypeScript 工作区与依赖安装不变）
- ADR-0036（per-session 监听与引用计数扩为按实例）
- ADR-0041（event-loop kind 模块的解码与修理由它自己回答）
- #86（本文对应的票）
- #85 / #103（唤醒载荷与详情拉取；params 是订阅配置，不是 payload）
