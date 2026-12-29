---
type: source
title: "Observation: Event loop auto-unlistens when maxFires is reached"
tags:
  - event-loop
  - listen
  - completion
status: observation
created: 2026-12-29
updated: 2026-12-29
slug: obs-2026-12-29-event-loop-auto-unlistens-when-maxfires-is-reached
relevance: medium
observed_at: 2026-12-29T02:17:57.794Z
source_context: Demoing pretty_task wake sources / event loops
---

# 🔍 Observation: Event loop auto-unlistens when maxFires is reached

Verified in a live demo session: event loop ev-mhgk3 (source demo-file, maxFires=2) reached fires 2/2, status flipped to completed, and its "listening" field became false without any explicit pretty_task_loop_unlisten call. The loop record and its history stayed intact (pretty_task_loop_list still lists both fires) — completion ends the schedule and the watch, never deletes the record. A new event loop ev-dg62b on the same source started listening normally afterwards, so completion frees the source watcher.

*Relevance: medium*
*Context: Demoing pretty_task wake sources / event loops*
*Tags: event-loop listen completion*

---
*Observed: 2026-12-29T02:17:57.794Z*
