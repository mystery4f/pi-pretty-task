---
type: source
title: "Observation: create_event listen: true arms loop at create (ADR-0068)"
tags:
  - pi-pretty-task
  - event-loop
  - listen
  - tools
  - limit
status: observation
created: 2026-12-29
updated: 2026-12-29
slug: obs-2026-12-29-create-event-listen-true-arms-loop-at-create-adr-0068
relevance: medium
observed_at: 2026-12-29T03:11:18.728Z
source_context: "Adding listen: true to pretty_task_loop_create_event"
---

# 🔍 Observation: create_event listen: true arms loop at create (ADR-0068)

`pretty_task_loop_create_event` now accepts optional `listen: Boolean` (default false). In `createEvent.execute`, after `loops.createEvent` succeeds, when `params.listen === true` it calls `events.wakeExclusiveNotice` + `events.listen` (same path as `pretty_task_loop_listen`); on success text is "Created and listening for event loop <id> (<name>)", on failure the loop is kept and text says "Created event loop ... but listening failed: <reason>" with a retry hint. Listeners belong to EventRuntime, not LoopTasks; `CreateEventLoopInput` unchanged. To fit the 18,000-char PROMPT_TEXT_LIMIT (only ~31 chars slack before), `create_event` name/params descriptions were shortened and the listen param description is "Also start listening at create."; usage-spec line is "- One source supplies keys; silent until listened to (or listen: true)." Tests: test/unit/source-commands.test.ts "create_event listen option".

*Relevance: medium*
*Context: Adding listen: true to pretty_task_loop_create_event*
*Tags: pi-pretty-task event-loop listen tools limit*

---
*Observed: 2026-12-29T03:11:18.728Z*
