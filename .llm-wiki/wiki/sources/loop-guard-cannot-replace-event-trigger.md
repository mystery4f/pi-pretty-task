---
type: source
title: 命令闸不能取代外部事件触发
status: insight
category: design
created: 2026-12-03
updated: 2026-12-03
slug: loop-guard-cannot-replace-event-trigger
---

# 命令闸不能取代外部事件触发

老板纠正（2026-12-03）：「`guard: { command, notifyExitCodes }` 这个不能取代我要的那个。」针对 [[sources/obs-2026-12-03-60-loop]] 里「#51 命令闸落地后，轮询类场景已顶掉 #60 一大半」的判断 —— 那条判断是错的，#60 不能被降级。

### 机制差异是根子

- `guard` 命令只在**调度到期那一刻**跑，检查周期等于 loop 自己的 `schedule`，再差也有 `MIN_FIRE_GAP_MS = 30_000` 的地板（`src/tasks/loop/loop-tasks.ts:399`，由 `nextFireBeyondGap` 施加）。事件发生了、闸没到期，就没有任何东西去看它。
- 外部事件触发是「事物变化即触发」，延迟与调度间隔无关，也允许 loop 的主体唤醒照样走 pump → gate → guard → iterations。

### 推论（影响 #60 的落地设计，尚未拍板）

- 不能把信号实现成「每个信号起一条检查命令」——那仍然是轮询，只是把周期交给外部。
- 上一版推荐里的「信号把 `nextFireAt` 提前到 `max(now, lastFireAt + floor)`」和零延迟目标直接冲突：地板会给事件最多 30 秒延迟。要么事件绕开地板（代价是风暴时每 30 秒以外的护城河失效），要么接受延迟并明说。这条必须由老板拍板，不能再按「和 #51 同口径」默认收下。


*Category: design*

---
*Captured: 2026-12-03*

## Related

_Add links to related pages._
