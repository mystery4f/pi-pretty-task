---
type: source
title: "Observation: Event loop expiry now completes on the pump (ADR-0069)"
tags:
  - event-loop
  - expiresIn
  - pump
  - ADR-0069
status: observation
created: 2026-12-29
updated: 2026-12-29
slug: obs-2026-12-29-event-loop-expiry-now-completes-on-the-pump-adr-0069
relevance: medium
observed_at: 2026-12-29T03:57:33.485Z
source_context: Fixing event loop expiry without events
---

# 🔍 Observation: Event loop expiry now completes on the pump (ADR-0069)

Fixed an expired event loop staying running/listening forever when no event arrives. `LoopTasks.pumpOnce` (`src/tasks/loop/loop-tasks.ts`) now checks running `event-loop` records against `expiresAt` and calls `endRecord(record, at, "completed")`. `EventRuntime.releaseEndedLoops()` (`src/tasks/loop/event-runtime.ts`) releases watches for ended loops (setListening false, unlisten, remove presence), called from `pumpSafely` and controller `pump` in `src/index.ts` after `loops.pump`. Paused loops are left until resume. ADR-0069 added; unit test in `test/unit/source-commands.test.ts` uses listen:true + expiresIn:"1s" + clock advance + harness.pump and asserts completed/listening false/source stop. Commit b5cf0f7.

*Relevance: medium*
*Context: Fixing event loop expiry without events*
*Tags: event-loop expiresIn pump ADR-0069*

---
*Observed: 2026-12-29T03:57:33.485Z*
