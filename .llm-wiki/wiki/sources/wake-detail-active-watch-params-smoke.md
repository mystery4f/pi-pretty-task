---
type: source
title: wake_detail 活动监听参数真实冒烟
status: insight
category: bugfix
created: 2026-12-28
updated: 2026-12-28
slug: wake-detail-active-watch-params-smoke
---

# wake_detail 活动监听参数真实冒烟

当前会话里真实验证 ADR-0066 的修复：先写用户级临时源 `wake-detail-smoke.ts` 与 `wake-detail-smoke.params.json`（`{"label":"base"}`），调用 `reload_runtime` 让新源进入会话快照；`pretty_task_wake_sources` 显示 `state: found`、`params: {"label":"base"}`。未监听时 `pretty_task_wake_detail(source="wake-detail-smoke", key="hello")` 返回 `detail:base:hello`；创建 event loop `params: {"label":"alpha"}` 并 `pretty_task_loop_listen` 后，同一调用不传 `loopId` 返回 `detail:alpha:hello`。临时 loop 和临时源随后删除。关键点：`EventRuntime.ensureSnapshot` 按会话缓存快照，新增或修改源后必须在当前会话 `reload_runtime`，否则 `pretty_task_wake_sources`/`wake_detail` 看不到新源。

*Category: bugfix*

---
*Captured: 2026-12-28*

## Related

_Add links to related pages._
