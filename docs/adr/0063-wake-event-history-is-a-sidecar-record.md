# 0063 — 唤醒事件历史：每源一份旁路文件，只供查看、不参与去重与唤醒

## 状态

已接受（2026-12-28）

实现 #90，补上 ADR-0056 的延后项「事件历史记录」；部分修订 ADR-0056（新增旁路历史文件，去重、200 key 环、忙时挂起、唤醒文本、presence 等其余决策不变），沿用 ADR-0057 的 `.ts` 源工作区规则（不改源契约、不加字段）。不新增模型工具、设置项或环境变量，不改 `USAGE_SPEC` 与工具文字预算。

## 背景

ADR-0056 把事件历史列为延后项。事件 loop 的记录只留 `lastEventAt` 与 `pendingWakeKeys / pendingWakeCount`，源报出的 key 到底是被唤醒、被合并、被去重挡掉、被挂起、被丢掉，还是在入口清洗时就非法，使用者与模型都看不见。排障一个外部源（邮件、PR、轮询接口）时最需要的恰好是「最近发生了哪些 key、每个 loop 分别怎么处理它们」。ADR-0058 已经明确不可信 payload 不落盘，历史只记事件身份与结局。

## 决策

### 文件与形状

- 新增 `src/sources/history.ts`，每源一份 sidecar：`<agentDir>/pretty-task/history/<safeSegment(sourceId)>.json`（`agentDir` 是 `$PI_CODING_AGENT_DIR`，紧跟 `pretty-task/presence/` 的布局；`safeSegment` 复用 `src/sources/state.ts` 的规则，`encodeURIComponent` 后把 `.`、`*` 也转义，空 id 写 `source`，防止路径穿越）。文件按源 id 共享、不分会话；源 reload 与 ADR-0057 工作区配置不碰这个目录。
- 文件形状（`version: 1`）：

  ```ts
  type WakeHistoryOutcome = "woke" | "merged" | "deduped" | "pending" | "dropped" | "invalid";
  interface WakeLoopOutcome {
    readonly loopId: string;
    readonly outcome: WakeHistoryOutcome;
  }
  interface WakeHistoryEntry {
    readonly at: number;
    readonly source: string;
    readonly key: string;
    readonly outcomes: readonly WakeLoopOutcome[];
  }
  interface WakeHistoryFile {
    readonly version: 1;
    readonly source: string;
    readonly entries: readonly WakeHistoryEntry[];
  }
  ```

- `entries` 旧 → 新追加；新事件 push 到末尾，超过 `WAKE_HISTORY_LIMIT = 500` 从头部滚动淘汰（保留最新 500 条）。
- 一次 source event（一次 `emit`，或一次非法输入）对应一条 entry。同一事件被多个 loop 处理时只写一条，`outcomes` 每个 loop 一项；同一个 key 被不同 loop 看到或重复 emit 不会把同一次事件拆成多条记录。`loopId: ""` 表示没有归属 loop 的结局（`invalid`、无监听时的 `dropped`）。
- entry 只有 `at`、`source`、`key`、`outcomes`，**绝不写 `payload` / `payloadTruncated` / 正文**。`at` 取 `WakeEvent.at`（源给的时间，未给时已归一为 `now`）；非法输入取可解析的有限 `at`，否则取 `now`；`key` 取清洗后的 key，输入连可用 key 都没有时写 `""`。
- 写文件走 `src/tasks/base/atomic.ts` 的 `writeAtomic`（同目录唯一临时文件 + rename，Windows 共享占用重试）。损坏文件（坏 JSON、字段形状不对、版本不认识、IO 错误）读作空历史，绝不抛错、不挡调度；下一次记录直接用新内容原子覆盖。历史读写失败只记日志或静默吞掉，不影响事件处理。
- `WakeHistoryStore` 在进程内按源串行做读-改-写，同一批事件的写入合并一次；事件分发只同步入队，不等待落盘；任何读取历史前先等该源队列落地。多会话共写同一文件时进程间不设锁：原子 rename 保证读不到半截 JSON，但后写者可能覆盖先写者的新增条目（仅供检查，可接受）。不引入 `.prev` 回退（历史丢失不是故障）。

### 结局判定（不改任何既有语义）

结局直接取既有判定路径的结果：`WakeDedupeRing.accept` 的调用次数与顺序、`pending` 计数、唤醒文本、`deliver` 次数一律不变。

- `invalid`：`LoadedWakeSource` 入口 `normalizeWakeEvent` 失败（非对象、key 缺失/空/非字符串/清洗后为空、`at` 非有限数）。在 `src/sources/handle.ts` 的 emit 入口旁路上报给运行时，记一条 source 级 entry，`outcomes: [{ loopId: "", outcome: "invalid" }]`。
- `dropped`：合法事件没有落到任何 loop：`stop()` 之后迟到的 emit、会话已关闭或 source 已不在 watch 表（source 级，`loopId: ""`）；或目标 loop 已删除、`listening: false`、`status !== "running"`（记到对应 `loopId`）。
- `deduped`：该 loop 的 200-key 环命中（`ring.accept` 返回 false），该 loop 的 outcome 记 `deduped`。
- `pending`：命中既有挂起条件（已有 pending、wake desk 忙、`inFlight`、未过 `MIN_FIRE_GAP_MS`），key 被 `appendPendingWake` 接收后，该 loop 先记 `pending`（立即入队，重启后仍能看到）。
- `woke` / `merged`：立即投递或挂起补发真正唤醒时，本次唤醒只带 1 个 key（`total <= 1`）记 `woke`，带多个 key（`total > 1`）记 `merged`。挂起补发成功后，把本次实际列进唤醒的 key 对应的该 loop `pending` entry 改成 `woke` / `merged`（按 `(source, key, loopId, outcome=pending)` 找最新一条）；被 500 条滚动挤掉、或只被 `pendingWakeCount` 计入却没进 5 个 key 列表的最老 key 保持 `pending`，不改挂起队列本身。
- 一次 dispatch 批内：先按事件创建 entry，逐 loop 处理时把 `{ loopId, outcome }` 追到同一 entry 上，整批结束后统一入队落盘；`deliver` 抛错时该 loop 记 `dropped`。
- 一次 emit 只记一条 entry；多 loop 只看同一 entry 的不同 outcome 项。

### 读取接口

- `EventRuntime`（`src/tasks/loop/event-runtime.ts`）新增：
  - `wakeHistory(scope: TaskScope, sourceId: string): Promise<readonly WakeHistoryEntry[]>`：等待该源写队列落地后读文件；损坏或 IO 错返回空数组，不抛。
  - `loopWakeHistory(scope: TaskScope, loopId: string): Promise<readonly WakeHistoryEntry[]>`：按 loop 记录的 `trigger.source` 读源历史，只保留 `outcomes` 中含该 `loopId` 的 entry（显示时取该 loop 的 outcome）；非 event-loop、已删除 loop 或无触发源返回空数组。
- 历史不参与任何判定：不进 `WakeDedupeRing`，不改 `pendingWakeKeys` / `pendingWakeCount`、`lastEventAt`、唤醒文本、30 秒地板、去重或挂起逻辑。历史写失败、文件损坏或读取失败时，事件路径与未加历史前逐字相同。

### 面板与工具展示

- 面板源详情：新增 `mode = "source"` 的源详情页。面板视图不预载全量历史，打开时经 `PanelSource.wakeHistory?.(sourceId)` 按需读取当前源的全部历史。入口：列表页按 `w`（存在 wake source 时可用；当前选中行是 event-loop 就打开它订阅的 source，否则打开第一个 source）。页头显示 `source: <id> · <layer> · <state> · listeners <...>`；主体按新 → 旧列历史，每行是时间 `HH:MM:SS` + key + 各 loop outcome（如 `ev-abc woke · ev-def deduped`，`loopId` 为空显示 `source`）。`↑/↓` 与 `PageUp/PageDown` 翻动，`tab` / `shift+tab` 切上/下一个 source，`←` / `Esc` 返回列表。没有历史写 `no wake events recorded yet`。行数受面板高度预算约束。
- 事件 loop 详情：`eventLoopPage.render` 从空函数改为真详情页（沿用 `renderLoopDetail` 的画法），事实区列 `Status / Kind / Source / Listening / Updated / Last event / Pending wake / Guard / Refusals / Prompt`（event-loop 没有 schedule / fires），保留 Iterations 区，追加 `History` 区：显示 `loopWakeHistory` 过滤结果，新 → 旧最多 `WAKE_HISTORY_DETAIL_ROWS = 10` 行，每行 `HH:MM:SS key <outcome>`，更多时顶部注明 `… N older`。打开详情时取历史，停留在详情期间随周期刷新重取。
- `pretty_task_loop_list`：event-loop 的 `describeLoop` 在 `pending wake` 之后追加 `history:` 块：`history: none`，或 `history: <N> entries` 加新 → 旧最多 10 行 `HH:MM:SS key <outcome>`（与面板同格式，只含有该 `loopId` outcome 的 entry）。不新增工具、参数、`USAGE_SPEC` 文案或工具文字预算；其他 loop 的输出逐字不变。
- 历史展示不提供删除或清空操作；用户可直接删除文件（删掉即从空开始）。

## Considered Options

- **payload / 正文也存进历史（弃）**：ADR-0058 已定不可信外部正文不落盘；历史只看「发了什么 key、每个 loop 怎么处理」，存正文会膨胀并让工具重读时再次注入外部内容。
- **按 loop 各存一份或一条 entry 只记一个 loop（弃）**：同一源事件被多 loop 看到时会产生多份重复记录，key 与时间难对齐；改成每源一份、每事件一条、`outcomes` 数组按 loop 过滤。
- **复用 loop 记录的 200-key 去重环或 pending 队列做历史（弃）**：去重环只有 key、没有时间与结局，且历史若反作用于环或队列就改变了既有语义；旁路只记录判定结果。
- **历史写失败时阻塞或抛给源 / 调度（弃）**：历史是检查用途，磁盘满、权限、坏文件不该挡事件唤醒；全部吞错，调度照旧。
- **多会话共写加文件锁（弃）**：presence 已证明无锁多会话是常态；检查用途接受跨进程后写覆盖先写，原子 rename 保证读不到半截 JSON。
- **在 200-key 环或 loop 记录里塞历史（弃）**：记录体积随事件线性膨胀，还要改 record schema 与 store 版本；sidecar 独立、可删、损坏可忽略。
- **新增模型工具读源历史（弃）**：票面只要求面板源详情、loop 详情与 `pretty_task_loop_list`；不加工具保持 15 个工具与提示词预算不变。
- **挂起事件只在补发时写历史，或一直把 `pending` 当最终结局（弃）**：立即写 `pending` 才能在重启或尚未补发时看见；补发成功再尽量更新为 `woke` / `merged`，被滚动淘汰或 counted-only 的 key 保持 `pending`。

## 后果

- 每个源多一份至多 500 条的小 JSON（只有 `at / source / key / outcomes`，无 payload）；重启或重载后历史仍在，删文件即重置。
- 事件分发多一次内存 append 与异步原子写（不 await 落盘，失败静默）；200-key 环大小与命中、`pendingWakeCount`、唤醒文本与 30 秒地板全部不变。
- 面板新增源详情（列表页 `w`）与 event-loop 真详情页（含 History）；`loop_list` 增 `history:` 块。列表页原有 wake-source 行格式不变，现有截图默认不变；新增详情页如有预览夹具再出图。
- 不新增设置、环境变量、`WakeSource` 契约字段或工具；源作者与 ADR-0057 的 `.ts` 工作区规则无需改动。
- 需要同步的文档：`GLOSSARY.md` 新增 **Wake event history** 词条；`README.md` 事件 loop 小节与面板说明补历史展示与 `w` 入口；`skills/pretty-task-sources/SKILL.md` 补历史文件位置、结局含义与排障用法；ADR-0056 的延后项注记「事件历史记录」标已落地并指向本文；`.llm-wiki/wiki/syntheses/pi-pretty-task-文档索引.md` 增加 0063 行。
- 实现改动面（批准后）：新增 `src/sources/history.ts`；改 `src/sources/handle.ts`、`src/tasks/loop/event-runtime.ts`、`src/tasks/loop/tools.ts`、`src/ui/panel/kinds/loop.ts`、`src/ui/panel/model.ts`、`src/ui/panel/tasks-panel.ts`、`src/ui/panel/view.ts`、`src/ui/panel/input.ts`、`src/ui/panel/wake-sources.ts`（或新建源详情渲染）、`src/ui/tasks-command.ts`、`src/index.ts`；不改 `src/sources/dedupe.ts` 语义，不改 store schema。
- 测试计划（实现时做）：
  - `test/unit/wake-history.test.ts`：文件路径安全（含 `/`、`..` 的 source id）、500 条滚动淘汰、损坏 JSON / 错误形状 / 错误版本读作空、重启（新 store 实例）读回、payload 不落盘（文件文本不含 payload）、写失败吞错。
  - `test/unit/event-runtime-*.test.ts`：六种 outcome 逐一记录；同一事件被两个 loop 处理只产生一条 entry 且含两项 outcome；多 key 批 `merged`、单 key `woke`；挂起 `pending` 与补发更新 `pending → merged/woke`；200-key 环大小与命中、`pendingWakeKeys` / `pendingWakeCount`、唤醒文本、30 秒地板与无历史基线一致；历史文件损坏或写失败不影响唤醒；迟到 emit 记 `dropped`。
  - 面板测试：列表页 `w` 进入源详情，显示跨 loop outcomes、翻页 / 切源 / 返回；event-loop 详情含 History 过滤到本 loop 且上限 10 行；无历史提示；行数预算不溢出。
  - 工具测试：`pretty_task_loop_list` event-loop 的 `history:` 格式、过滤与上限，非 event-loop 输出不变。
  - 集成：真实 `.ts` 源 emit 到多个 loop，重建 runtime（模拟重启）后历史仍在，损坏文件被忽略且唤醒正常。
- 预览与金样：列表页与源区文案不变，`npm run preview:check` 应保持通过；若预演夹具新增 event-loop 详情或源详情页，再按 `npm run preview` 重出帧与截图。

## 相关

- ADR-0056（部分修订：新增唤醒事件历史；其余去重、挂起、唤醒文本决策不变，本文落地其延后项「事件历史记录」）
- ADR-0057（`.ts` 源工作区；历史文件不进工作区）
- ADR-0058（载荷不落盘；历史只记 key 与结局）
- ADR-0041（kind 模块归属：面板页面面）
- #90（本票）
