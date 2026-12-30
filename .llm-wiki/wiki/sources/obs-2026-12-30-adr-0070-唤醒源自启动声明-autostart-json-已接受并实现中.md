---
type: source
title: "Observation: ADR-0070: 唤醒源自启动声明（.autostart.json）已接受并实现中"
tags:
  - adr
  - adr-0070
  - autostart
  - wake-sources
  - ticket-106
  - pi-pretty-task
status: observation
created: 2026-12-30
updated: 2026-12-30
slug: obs-2026-12-30-adr-0070-唤醒源自启动声明-autostart-json-已接受并实现中
relevance: high
observed_at: 2026-12-30T04:14:17.205Z
---

# ⭐ Observation: ADR-0070: 唤醒源自启动声明（.autostart.json）已接受并实现中

Ticket #106. ADR-0070 (docs/adr/0070-source-autostart-declaration.md, commit 0e78e5b) accepted: wake source `.ts` files may carry a sidecar `<stem>.autostart.json` with `when` ({env: var name non-empty, path: relative to session cwd, stat exists; absent = always}) and `loop` (create_event field subset: prompt required, name/params/guard/maxFires/expiresIn). Evaluated at EventRuntime.attach and end of reload only for loaded sources: condition met → create event loop (autoStartFile = sidecar path) and listen, or listen an existing running not-listening one; paused/completed untouched; condition unmet → unlisten the listening one (record kept). Invalid declaration does not skip the source. EventLoopTask gets optional autoStartFile; WakeSourceListing gets autostart. No new tool/settings/env; no task file version bump. Implementation delegated to worker in worktree .worktrees/feature-106-autostart (branch feat/106-autostart).

*Relevance: high*
*Tags: adr adr-0070 autostart wake-sources ticket-106 pi-pretty-task*

---
*Observed: 2026-12-30T04:14:17.205Z*
