---
type: source
title: 重载只在回合空闲时执行
status: insight
category: pi-core
created: 2026-12-10
updated: 2026-12-10
slug: reload-runs-only-when-the-turn-is-idle
---

# 重载只在回合空闲时执行

pi core 的 `/reload` 要等 agent 回合结束才执行：回合忙时它被拒绝或排队，表现出来是「命令发了没反应」。所以排查三步按顺序：命令是否真的进入 pi（session 记录里的 `reload` 行）→ 是否因忙碌被拒（等回合空闲后重试）→ 是否卡在握手（`dist/core/agent-session.js:3141 reload()` 里 `emitSessionShutdownEvent` → `invalidate()` → 重建 → `session_start(reason:"reload")`）。

配套的行为约束：请用户执行 `/reload` 就该结束回合，不要在同一回合 sleep 或轮询——等待本身让 reload 永远等不到空闲。


*Category: pi-core*

---
*Captured: 2026-12-10*

## Related

_Add links to related pages._
