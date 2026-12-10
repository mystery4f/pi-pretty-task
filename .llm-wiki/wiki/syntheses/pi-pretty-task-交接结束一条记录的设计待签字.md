---
type: synthesis
title: pi-pretty-task 交接：结束一条记录（已实施，lifecycle 模块）
tags:
  - handoff
  - pi-pretty-task
  - architecture-review
aliases:
  - 结束一条记录的设计
  - 候选一设计稿
  - 架构评审第三轮交接
recall_triggers:
  - 结束一条记录
  - endRecord
  - 手抄三件套
  - endedAt updatedAt
  - settleMissedTurn
  - 没轮到的步骤
  - 架构评审 2026-12-10
created: 2026-12-10
updated: 2026-12-10
---

# pi-pretty-task 交接：结束一条记录（已实施，lifecycle 模块）

第三轮架构评审（技能 `improve-codebase-architecture`，2026-12-10）的交接页。评审报告是本机临时目录里的 `architecture-review-20261210-1157.html`，不入库，内容收在第一节。老板授权代选（「我累了，你看着弄」），于是选了首推的第一条；本文是它的设计稿，**等签字，源码一行没动**。更早的交接见 [[pi-pretty-task-交接v02-收尾状态]]，文档地图见 [[pi-pretty-task-文档索引]]。

## 这轮评审的六个候选

行号是评审当时逐条对过源码的；候选二的「面板只数两种等待」是有意还是遗漏没有确认。

| 编号 | 候选 | 强度 | 问题一句话 | 主要位置 |
| --- | --- | --- | --- | --- |
| 1 | 结束一条记录 | Strong | 「状态、结束时刻、最近更新时刻」这组写入在三种 kind 里手抄 14 处；链的「把没轮到的格子标掉」抄了四遍，且已漂移 | `src/tasks/process/process-tasks.ts`、`src/tasks/loop/loop-tasks.ts`、`src/tasks/chain/` |
| 2 | 谁在等、放走谁 | Strong | 数「有几种等待」的三处数得不一样（两处 2 种、一处 3 种）；放走后给用户看什么仍留在组合根 | `src/entry/release.ts:91-92、108-109`；`src/index.ts:493-494、556、567-605`；`src/ui/panel/list.ts:200-213` |
| 3 | 一次结束该谁说话 | Strong | 任务结束后「发通知、推链、记一次触发」的三分派住在组合根，一处手拼 11 个字段 | `src/index.ts:369-386、437-451` |
| 4 | 范围内 Task 清单 | Worth exploring | 同一段「读运行目录、拼清单」抄三处 | `src/ui/tasks-command.ts:178-187、203-214、392` |
| 5 | 一次 fire 的结局 | Worth exploring | 一次触发的结果 11 个字段，被逐字段再抄一份存进记录；与候选三互补 | `src/tasks/loop/loop-tasks.ts:103-117、1037-1049`；`src/tasks/base/task.ts:145-170` |
| 6 | signal / guard 判据 | Speculative | 同一对判据在面板与行过滤各写一遍 | `src/ui/panel/kinds/loop.ts:75、102`；`src/ui/panel/row-filter.ts:40、44` |

- 看过但排除：`src/tasks/process/wait-gate.ts`（81 行、有 70 行直测，是真缝）、`src/tasks/kinds.ts`、`src/tasks/base/config-document.ts`、`src/config/settings.ts`、`src/ui/panel/tasks-panel.ts`、`src/tasks/process/tools.ts`。
- 子代理提出、没人核实的线索：`FireRecord` 副本的用途；`src/tasks/loop/kind.ts` 里两个 loop kind 是否必须同住；`src/tasks/loop/iterations.ts:380-398` 的 `this.turn` 单槽；`src/tasks/process/process-tasks.ts:428-431、1383-1406` 的第二张 session 表。

## 候选一的现状（2026-12-10 逐行核过）

「结束一条记录」= 把 `status` 换成六个结束词之一、写下 `endedAt`、把 `updatedAt` 推到同一时刻。`docs/adr/0010-task-recency-is-persisted.md` 的后果一节写着「每个 kind 都要在自己的状态迁移处调用同一个 touch，漏掉就会表现为这行不动」，但这个 touch 从没成为一个模块，于是各抄各的。

| 位置 | 结束谁 | 多写的字段 | 备注 |
| --- | --- | --- | --- |
| `src/tasks/process/process-tasks.ts:1237-1300` | 进程 | `exitCode`、`killReason`、`error` | 私有方法 `finish`；唯一带幂等守卫的一处（`:1263` `if (task.endedAt !== undefined) return;`） |
| `src/tasks/process/kind.ts:41-54` | 进程（重启修复） | 清 `pid` | 复制出新记录，不原地改 |
| `src/tasks/loop/loop-tasks.ts:1435-1442` | 循环 | 清 `nextFireAt` | 私有方法 `finish`，10 个调用点；只收 `completed` / `failed`，收不下「带原因的失败」 |
| `src/tasks/loop/loop-tasks.ts:1273-1277` | 循环（时间表解析失败） | `error`、清 `nextFireAt` | 绕开 `finish` 手抄 |
| `src/tasks/loop/loop-tasks.ts:813-816` | 同上（`resume` 分支） | `error`、清 `nextFireAt` | `updatedAt` 由 `:919` 的统一落点推进 |
| `src/tasks/loop/loop-tasks.ts:859-862` | 同上（`rearm` 分支） | 同上 | 同上 |
| `src/tasks/chain/chain-tasks.ts:197-200` | 链（用户停止） | `killReason` | |
| `src/tasks/chain/chain-tasks.ts:223-225` | 没轮到的 step | | `stopped` |
| `src/tasks/chain/chain-tasks.ts:294-297` | 链（跑完或失败） | `error` | |
| `src/tasks/chain/chain-tasks.ts:302-305` | 没轮到的 step | `error` | `skipped`，原因 `parent <id> did not succeed: …` |
| `src/tasks/chain/chain-tasks.ts:325-332` | 追加进结束窗口的 step | `error` | `skipped` 或 `stopped`，规则同上两处 |
| `src/tasks/chain/kind.ts:63-66` | 链（重启修复） | | `interrupted` |
| `src/tasks/chain/kind.ts:70-71` | 没轮到的 step（重启修复） | | `stopped`，**不写 `endedAt`** |
| `src/tasks/chain/chain-tasks.ts:393-396` | 链（跑完后追加，撤回结局） | 清 `endedAt`、`error` | 结束的逆操作，全仓库只此一处 |

不在范围内：Iteration 与 FireRecord 的结束（`src/tasks/loop/iterations.ts`、`src/tasks/loop/loop-tasks.ts:1042、1330`）是子记录，各有各的形状，属于候选五。

### 查出来的漂移

- 用户停止链时，没轮到的 step 写 `endedAt`（`src/tasks/chain/chain-tasks.ts:224`）；重启修复把它们标 `stopped` 时却不写（`src/tasks/chain/kind.ts:70-71`）。两处本该是同一句话，`src/tasks/chain/kind.ts` 的注释自己写着「the same word a user's stop leaves on them」。
- 从 `settleOpenChains`（提交 `cbf1264`，当时在 `src/tasks/base/task-store.ts:424-443`）起就是这样，ADR-0041 原样搬进 kind 模块，不是回归。
- 看得见的后果只有一处：链详情页 step 的时长按 `(step.endedAt ?? now) - step.createdAt` 算（`src/ui/panel/render-chain.ts:75`；`src/tasks/base/format.ts:13-15` 的 `elapsedOf` 同一算法），所以重启后被标 `stopped` 的格子时长一直涨，用户手动停止的则定格。

## 设计

依赖分类是 in-process：纯内存里改记录，没有 I/O。直接加深，不需要端口，也不需要适配器；缝就是模块边界，不给测试留后门。

### base 模块：`src/tasks/base/lifecycle.ts`（新文件）

- `endRecord(task, at, status, error?)`：原地结束一条记录，返回是否真的结束了。`status` 只收六个结束词（类型 `EndedStatus`：`completed` / `failed` / `killed` / `interrupted` / `stopped` / `skipped`）；写 `status`、`endedAt`、`updatedAt` 三件套；循环记录顺手清 `nextFireAt`（字段注释本来就写着「absent when paused or finished」）；给了 `error` 才写。记录已结束则什么都不做、返回 `false`。
- `reopenRecord(task, at)`：结束的逆操作，只有「跑完的链再追加一格」用到。写 `running`、清 `endedAt` 与 `error`、推进 `updatedAt`。
- 分工：「为什么结束」（状态与原因）仍由各 kind 决定，这个模块只管「怎么写」。`error` 四个 kind 都有但 `TaskBase` 没声明，类型上挪进 `TaskBase`，磁盘形状不变。

### 链模块：「把没轮到的格子标掉」只写一份

- 从 `src/tasks/chain/kind.ts` 导出一个函数（暂名 `settleMissedTurns(chain, records, at)`，返回标了几格）。规则：链自己是 `failed` → step 标 `skipped`，原因 `parent <chainId> did not succeed: <chain.error ?? "a step failed">`；其余结局（`killed` / `interrupted`）→ 标 `stopped`；只动仍是 `waiting` 的 process 记录。
- 四个调用点：`src/tasks/chain/chain-tasks.ts` 的 `stop`、`end`、`settleMissedTurn`，和 `src/tasks/chain/kind.ts` 的 `settle`。私有方法 `settleMissedTurn` 退化成「链不在跑就调它一次，标到了才落盘」。
- 落在 `chain/kind.ts` 而不是 `chain-tasks.ts`：加载修复发生在任何 store 存在之前，只能由 kind 模块提供。import 方向 `chain-tasks.ts` → `chain/kind.ts` → `base`，无环（Biome 的 `noImportCycles` 会验证）。这是 store 第一次 import 自己的 kind 模块。

### 各处怎么接

- 进程 `finish`：先用退出码、终止原因、失败原因算出状态与原因文本，再调 `endRecord`，守卫改用它的返回值。字节计数、`session.running` 等收尾仍在守卫之前，晚到的退出照旧只改进字节数；`killReason` 与「被杀时清掉过期的 `error`」留在 `finish`。
- 进程重启修复：仍复制新记录，复制后调 `endRecord`。
- 循环：删掉私有 `finish`，10 个调用点直接调 `endRecord(task, at, "completed")`；3 处时间表解析失败调 `endRecord(record, at, "failed", …)`。
- 链：`stop`、`end`、重启 `settle` 先 `endRecord` 链本身，再调 `settleMissedTurns`。落盘与通知的先后不变，`stop` 里「先落盘再杀进程」那段注释原样保留。

### 考虑过、不采用

- 把 `end` 挂到 kind 表（`TaskKindRecord.end`）：四个实现各写一遍同一条五行规则，只有循环多清一个字段；链还要跨 kind 去结束 process 记录。更浅，代码更多。
- 把落盘并进去：三个 kind 落盘时机不同（链攒几次改动一次落盘，进程要「记录先落盘再发通知」），并进去就得改时序。
- 状态迁移表：没有第二种实现要换，是只有一个适配器的假缝。

### 测试

- 现有测试全部原样保留。它们都从 store 接口进去断言结果（`test/integration/chain-tasks.test.ts`、`test/integration/chain-tools.test.ts`、`test/unit/chain-enqueue-race.test.ts`、`test/unit/loop-tasks.test.ts`、`test/unit/process-survived-stop.test.ts`、`test/unit/task-store.test.ts`、`test/integration/task-persistence.test.ts`、`test/integration/task-recency.test.ts`）；竞态测试的注入点是 `queueStep`，不在结束代码上。它们就是「这次重构没改行为」的证据。
- 重启修复那条测试（`test/unit/task-store.test.ts:739`）用 `toMatchObject` 只钉 `status`，补写 `endedAt` 不会让它变红；实现时给它加一句断言钉住新规则。
- 新增一份直测 `test/unit/lifecycle.test.ts`：每个 kind × 每个结束词写齐三件套；已结束再结束被拒；循环清 `nextFireAt`；`reopenRecord` 清掉的正好是 `endRecord` 写的；链的 `settleMissedTurns` 在失败、被杀、重启三种结局下给 step 同样的记录，跑过的格子不碰。
- 没有旧测试要删：今天没有测试伸进这几个私有方法。

### 行为变化与风险

- 重启修复后被标 `stopped` 的 step 多一个 `endedAt`。字段本来可选，旧记录照常读，store 版本不动。
- 幂等守卫从「只有进程有」变成「处处都有」。现在没有任何一条路会结束两次，看不出差别；它防的是以后。
- 循环 `resume` / `rearm` 两处解析失败，`updatedAt` 会被写两次，值相同。
- 不改记录形状、不改工具文字、不改面板键位、不动 README。版本按补丁号走。

## 等老板拍板

回「按推荐做」就全按推荐；想改哪条就只说那条。

- **范围**：只收「怎么写结束」（base 两个函数加链的一个函数），「为什么结束」留在各 kind。推荐：是。
- **漂移**：重启修复标 `stopped` 时补写 `endedAt`，与用户停止一致。推荐：补。
- **`reopenRecord` 搬不搬**：只有一个调用点，搬是为了让「结束写了什么、撤回就要清什么」住在一起。推荐：搬。
- **文件名**：`src/tasks/base/lifecycle.ts`（`TaskStatus` 的注释本来就叫它 lifecycle）。推荐：用这个。
- **词表与 ADR**：给 `GLOSSARY.md` 加词条「Ending（结局）」，只写概念不写实现；不新增 ADR，旧 ADR 不动（可逆、不意外、没有真取舍，记 ADR 的三个条件一条都不满足）。推荐：加词条、不记 ADR。

## 签字后的做法

- 分三块交付验收，每块单独给看：base 模块加直测；各 kind 接入、现有测试不动；漂移修正加词表。
- 闸门逐条跑、逐条看退出码：`npm run check`、`npm run lint`、`npm run test:unit`，再跑改到的集成测试文件。
- 发布（版本号、tag、Release）仍等老板说走。

## 签字与进度

- 2026-12-10 老板回「按推荐做」，五项全按推荐。
- 第一块已验收（`49331f7`，老板 2026-12-10 回「go」）：`src/tasks/base/lifecycle.ts`（`endRecord`、`reopenRecord`、`EndedStatus`），直测 `test/unit/lifecycle.test.ts` 30 例，`error` 的声明从三个 kind 挪进 `TaskBase`。
- 第二块已本地提交、未推送（`10d162d`），等验收。接入点：进程的 `finish` 与重启修复；循环 10 处完成点与 3 处时间表解析失败；链的 `stop`、`end`、`revive`、重启 `settle` 与「结束后又追加」。`settleMissedTurns` 从 `src/tasks/chain/kind.ts` 导出，返回标了几格，运行中的链不碰。Task 记录上写 `endedAt` 的只剩 `src/tasks/base/lifecycle.ts`（`FireRecord` 与 Iteration 的结局不在本轮范围）。
- 第二块与设计的两处出入。(1) `endRecord` / `reopenRecord` 的入参从 `Task` 改成结构类型 `EndingRecord`（`TaskBase` 的五个字段加可选的 `nextFireAt`），因为循环 store 传的是 `LoopBase`，它不在 `Task` 联合里。(2) `test/unit/task-store.test.ts` 有两条用例的夹具造出「`running` 却带 `endedAt`」的记录（真仓库写不出来），各加一行 `delete ….endedAt`，与同文件其它用例一致；这是「现有测试不动」唯一破例的地方。
- 漂移修正随第二块落地：重启修复标 `stopped` 的 step 现在带 `endedAt`，`test/unit/task-store.test.ts` 那条断言已补。闸门退出码都是 0：`npm run check`、`npm run lint`、`npm run test`（65 个文件 793 例，单元加集成）。
- 第三块只剩：`GLOSSARY.md` 词条「Ending（结局）」。
- 待核实的线索，不在本轮范围：`stop` 先落盘「链被杀」再去停当前 step，两步之间崩溃的话，重启后 `settle` 只收拾 `running` 的链，仍 `waiting` 的格子没人标。
- 2026-12-10 第三块落地（`280630d`，`GLOSSARY.md` 的 **Ending** 词条），本轮三块全部完成。
- 2026-12-10 收尾：这一轮的成果随 1.13.0 一起发（与重载交接同版本）；验收结论「过」——`endRecord` 是唯一的结局写者，`endedAt` 只在 `src/tasks/base/lifecycle.ts` 里写，重启后 step 的时长不再继续增长。
- 2026-12-10 候选 2–6 全部落地或归档：候选 2 #71（`16a0bc3`）、候选 3 #72（`27f05c6`）、候选 4 #73（`4c07d0b`）、候选 5 #74（`27f05c6` 同提交）、候选 6 #75 按票面判据归档（`not planned`：循环行近期不加状态，重复就还赚不回来）。另有 #76（`01a4e9c`，关机放人有界等待）、#77（`c9446bd`，每次原子写独立临时文件）、#70（`52beba1`，`onReload: "detach"` 让一次性命令不跨重载）。六条评审候选至此全清，全部在 main 上，未发版。
- 2026-12-10 预览基线的一处遗漏随 #71 落在 main 上：`scripts/preview` 的假面板源还叫 `foreground`，故事板少了接管提示，CI 的 `preview:check` 在 `4c07d0b` 那格红了。修法见 `3d6d843`。
