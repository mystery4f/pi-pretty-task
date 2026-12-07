# 0044 — 组合根只接线：放人策略搬出 `index.ts`

## 状态

已接受（2026-12-07）

## 背景

- `src/index.ts` 935 行，`createExtension` 一条函数占 631 行。架构评审把它列为候选四：「941 行组合根里住着放人+steer、通知、唤醒投递、状态行、retry 计数」。
- 组合根本来就该有 600 行：注册工具、命令、事件、快捷键、过期清理，每条都要引用它刚建出来的对象。问题只在于它是否还替别人做决定。

## 决策

- 搬 `src/index.ts:156-305` 那一段进 `src/entry/release.ts`：`RELEASE_MESSAGE_TITLE`、`STEER_WAIT_MS`、`STEER_POLL_MS`、`LetGoOutcome`、`LetGoOptions`、`sendSteer`、`letOneGo`。它们是决定——候选有几个、编辑器的往返、消息在放人之前还是之后进队列——不是接线。
- 其余四个区域留在原处，理由是实测而不是行数：通知块（`src/index.ts:494-580`）已经在调 `createTerminalNotifications`，唤醒投递是 `wakes.flush()` 与 `sendLoopWake` 的接线，状态行是 `publishStatus` 的接线加一个 `statusUi`/`statusScope` 闭包，retry 计数是 `iterations.recordAttempt` 加 `retryBudget` 三行。搬它们只会多一层参数传递，不会让任何一个决定离开根。
- `index.ts` 785 行，只剩「建对象、连事件、调别人的函数」。

## 后果

- 放人策略可以脱离 pi 测：`letOneGo` 的输入是 `ForegroundRunner`、`ProcessTasks` 与三个回调，不碰 `ExtensionAPI`。
- 根里再冒出一段带分支的策略，就是「它该不该在 `entry/` 里」的问题，而不是继续往 `createExtension` 里加。

## 未做

- 没有为了行数去拆 `createExtension`（组合根拆成多个函数只会把 631 行摊成三个 200 行的闭包共享同一批局部变量）。
