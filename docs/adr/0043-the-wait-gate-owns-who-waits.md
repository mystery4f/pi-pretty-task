# 0043 — 等待门：谁在等、怎么放人，只写一处

## 状态

已接受（2026-12-07）

## 背景

- `ProcessTasks`（`src/tasks/process/process-tasks.ts`）有八个等待协调方法：`waitMany`、`waiterCount`、`awaitRun`、`blockedCount`、`releaseBlocked`、`registerWait`、`waitCount`、`releaseWait`。
- 其中两对是同一套规矩的两份实现：`blocked`（阻塞运行，键是 session+task）与 `waits`（`pretty_task_bg_wait`，键是 tool call id）各自写了一遍「零个答 nothing、多个答 ambiguous 且一个也不放、一个才放」和一遍「整秒」的取整。
- 快捷键处理在 `src/index.ts` 里直接读这两个计数、调这两个释放方法：组合根因此知道等待的内部结构。

## 决策

- 新增 `src/tasks/process/wait-gate.ts`：`WaitGate<T>` 收一个条目表、一个注入的时钟，负责 `add`（返回按身份匹配的摘除句柄）、`count`、`secondsSince`、`releaseOne`（零/多/一与「放不动就答 nothing」的唯一实现）。
- `ProcessTasks` 保留两个门（`blocked` 与 `waits`），各自把 `releaseOne` 的答案映射成自己的形状：`BlockedRelease` 说 `taskId`，`WaitRelease` 说 `ids`——两者陈述的事实不同，不合并。
- `waitedSeconds` 从 `ProcessTasks` 删除：取整只在门里做一次。
- 等待本身（`waitMany`、`holdTurn`、`awaitRun`）留在 `ProcessTasks`：等一个任务结束和数「谁在等」是两件事，门的职责只有后者。

## 后果

- 零/多/一这条规则与它的注释只剩一处；两个门的行为不可能再各自漂移。
- 新增一种可被快捷键放走的等待 = 一个门加一处答案映射，不再复制释放逻辑。
- `test/unit/wait-gate.test.ts` 直接测规则（零、多、一、已放完、句柄身份、不到半秒取整），不必起进程。

## 未做

- `src/index.ts` 对四个方法的直接调用没有合并成一个门面——那是候选四（`index.ts` 只接线）里的事，本次不提前做。
