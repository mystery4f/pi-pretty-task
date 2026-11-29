# 0030 — `pretty_task_bg_wait` 支持多任务 `ids` 与 `mode: "all" | "any"`

## 状态

已接受（2026-11-29）；同日修订移除单数 `id`，见文末「修订」

## 背景

ADR-0028 把「同时有别的活可干、或多条互不依赖的后台命令并行跑」归入不带 `wait` 的真后台：先并发启动多条 `pretty_task_bg_run` 拿到一组 task id，手头活干完后再用 `pretty_task_bg_wait` 收集结果。

但 `pretty_task_bg_wait` 此前只接受单个 `id: string`。当一个回合里并发起了 $N$ 条后台任务（例如多模块测试、多目标构建或并行探测脚本）时，调用方只能串行调 $N$ 次 `pretty_task_bg_wait`：
- 每次调用只盯一个 id，超时预算按次累加而不是共享同一个窗口；
- 若调用方需要「任意一条先出结果就先处理」（`any`），单 id 接口完全无法表达，只能退回短超时轮询；
- 串联 $N$ 次等待要多付 $N-1$ 个模型回合。

## 决策

### 参数与二选一约束（已由文末「修订」取代：`id` 已移除）

`pretty_task_bg_wait` 的参数扩展为 `id` 与 `ids` 二选一，并新增 `mode`：
- `id?: string`：单任务等待，保持既有签名、文本格式与 `details` 结构完全兼容；
- `ids?: string[]`：多任务等待（1–20 个任务 id，按出现顺序去重）；
- `mode?: "all" | "any"`：配合 `ids` 使用，默认 `"all"`。`"all"` 等到全部任务结束或共享超时到点；`"any"` 在任意一条任务已结束或率先结束时立即返回，并附带全部请求任务的当前视图；
- `timeoutSeconds?: number`（1–600，默认 60）：对整次调用生效，所有被等任务共享同一个截止时间。

同时传入 `id` 与 `ids`、两者皆缺、`ids` 为空或超过 20 条、或列表中含空字符串，均在进入 store 前直接拒绝并给出纠偏提示。若列表中任一 id 不存在或是 Chain id（`ch-…`），在挂载任何监听器前整次拒绝；遇到 Chain id 时沿用单任务规则指路 `pretty_task_bg_status id=<chainId>` 查看当前步骤。

### 复用 `holdTurn` 与 `session.waiters`，零监听器泄漏

`ProcessTasks.waitMany` 不另起轮询，直接在 `session.waiters` 与 `holdTurn` 上组合：
- **`mode: "all"`**：对所有仍在运行（`session.running.has(id)`）的任务并行启动共用同一 `timeoutMs` 与 `signal` 的 `holdTurn`（`Promise.all`）。已结束的任务无需挂监听器；运行中任务各自结束时立即在 `settle("ended")` 中摘除自己的监听器和定时器，超时或 Esc 中断时所有剩余 `holdTurn` 同步释放。
- **`mode: "any"`**：若请求列表中已有任务处于结束态（`!session.running.has(id) && task.endedAt !== undefined`），无需等待直接返回；否则对所有运行中任务启动 `holdTurn`，通过 `expose` 收集每条等待的 `release` 句柄。任一任务率先结束、超时或 Esc 中断时，立即遍历调用其余任务的 `release()`，在同一微任务内把所有未完任务的 `session.waiters` 监听器、定时器与 `AbortSignal` 监听器全部清零。

### 输出尾部预算均分

多任务等待返回时，凡在本次返回时已处于完成态（`item.waited === true`）的任务，均按 ADR-0025 附带输出尾部；总字节预算仍封顶在 `BLOCKED_OUTPUT_BYTES`（16 KiB），由本次已完成任务数均分（每条最多 200 行、`Math.floor(16384 / completedCount)` 字节），未完成任务只回运行中视图，不附带尾部。

## 后果

- 并行后台任务的汇聚从 $N$ 次串行回合收敛为 1 次调用，且共享同一个 `timeoutSeconds` 截止窗口。
- `mode: "any"` 让「多路探测谁先返回先看谁」无需退化为短周期轮询，且 `release()` 保证其余仍运行任务上不残留半个 waiter。
- 单 `id` 调用的返回文本和 `details` 字段完全不变，既有调用方与测试零破坏——**同日修订撤回**：`id` 已移除，`details` 统一为 `tasks[]` 形状，见下文「修订」。

## 修订（2026-11-29）：移除单数 `id`，只留 `ids`

### 先量再删

`scripts/wait-stats.mjs` 新增 `waitShape` 计数后，10 天窗口（91 个会话）的数字：720 次 `pretty_task_bg_run`、380 次 `pretty_task_bg_wait`，其中 `withId` 380、`withIds` 0、`withBoth` 0、`withNone` 0；`idFromPreviousRun` 323（85.0%）——被等的 id 就是同会话上一条 run 刚返回的那个，其中 233 次紧贴在 run 之后（ADR-0028 违规）、6 次是 `wait: true` 到点后的合法续等。

结论：`id` 是当时唯一的入口，所以 100%；而「等的是上一条 run」这件事和拼写无关——移除 `id` 不改变任何一次等什么，只省掉双入口的分支、两处 nudge 和 schema 里的一个字段。ADR-0028 的违规仍由 run 内 `wait: true` 与 nudge 治，本修订不替它邀功。

### 一致性：别名周期取 0，其余四个工具保持单数 `id`

`pretty_task_bg_status` / `bg_logs` / `bg_grep` / `bg_kill` 各自只作用于一个任务（看一个、读一个、搜一个、杀一棵树），`bg_wait` 是唯一的多目标操作，所以只有它用复数。模型按每个工具自己的 schema 传参，不是按上一个工具的习惯传参；真正会出错的只有「沿用旧写法给 `bg_wait` 传 `id`」，这一种由显式拒绝兜住。

- 不选「五个工具统一写法」：`bg_kill` 多棵树的顺序、`bg_grep` 多文件怎么回，都要另立 ADR，那是更大的改动，不是更深的。
- 不选「别名保留一个 minor 周期」：别名意味着双分支、两处 nudge、README 与测试继续两种写法并存，一个周期后还要再删一次；而残留的 `id` 已被证明会原样到达 `execute`（pi 的 `validateToolArguments` 用 `compile(schema, { coerce: true })` 校验，`Type.Object` 默认不带 `additionalProperties: false`），与其静默接受，不如一次切断并教会新写法。

### 行为与钉死

- 残留 `id`（含 `id` 与 `ids` 同传）→ `pretty_task_bg_wait takes ids, not id: pass ids: ["bg-x"] (one or more task ids). Nothing was waited for.`，不挂任何监听器。
- 缺 `ids`、`ids` 为空或超 20 条、含空串：沿用原拒绝文案，指路 `ids: ["bg-123ab"]`。
- `details` 只剩一种形状：`{ mode, waited, cancelled, firstEndedId?, tasks: [...] }`，单任务等待读 `tasks[0]`；`ProcessTasks.wait` 删除，store 层统一走 `waitMany`。
- 钉死：`test/integration/process-tasks.test.ts`「refuses a stray id exactly as pi hands it over, and points at ids」——先经 pi 自己的 `validateToolArguments` 校验，再把结果交给 `execute`。

### 验证口径

`node scripts/wait-stats.mjs --json --days N` 的 `withId` 趋近 0、`withIds` 占满；会话记录里零「takes ids, not id」、零参数校验拒绝。
