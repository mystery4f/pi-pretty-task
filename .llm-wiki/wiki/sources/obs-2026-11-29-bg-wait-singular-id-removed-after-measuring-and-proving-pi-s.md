---
type: source
title: "Observation: bg_wait singular id removed after measuring and proving pi-schema passthrough"
tags:
  - pi-pretty-task
  - bg_wait
  - ids
  - pi-schema
  - validation
  - adr-0030
status: observation
created: 2026-11-29
updated: 2026-11-29
slug: obs-2026-11-29-bg-wait-singular-id-removed-after-measuring-and-proving-pi-s
relevance: high
observed_at: 2026-11-29T07:33:28.630Z
source_context: "pi-pretty-task: executing the approved id-removal prompt after Slice C"
---

# ⭐ Observation: bg_wait singular id removed after measuring and proving pi-schema passthrough

Removed the singular `id` entry from `pretty_task_bg_wait` (ADR-0030 revision, 2026-11-29). Measurement first: `scripts/wait-stats.mjs` now emits `RUN_RESULT` entries from `pretty_task_bg_run` toolResults (`details.id`) and counts `withId/withIds/withBoth/withNone/idFromPreviousRun`; 10-day window = 91 sessions, 720 runs, 380 waits: withId 380, withIds 0, idFromPreviousRun 323 (85.0%), adjacent 233, deadlineContinues 6 — so removing `id` changes what is waited for zero times; it only deletes the dual-entry branch, two nudge sites and one schema field. Validator proof: pi validates tool args in `@earendil-works/pi-ai/dist/utils/validation.js:49` `validateToolArguments` = `compile(schema, { formats, coerce: true, unresolvedRefs: "reject" }).parse(...)`; an undeclared `id` passes through untouched (`{"id":"bg-1"}`), a single value is coerced to a one-item array, `null` in an optional is dropped. Therefore `src/tasks/process/tools.ts` wait.execute now checks `"id" in params` and refuses: `pretty_task_bg_wait takes ids, not id: pass ids: ["bg-x"] (one or more task ids). Nothing was waited for.` `details` has one shape (`{ mode, waited, cancelled, firstEndedId?, tasks[] }`); `ProcessTasks.wait` deleted (store seam is `waitMany` only); `test/support/extension-harness.ts` gained `toolParameters(toolName)`. Pinned by `test/integration/process-tasks.test.ts` "refuses a stray id exactly as pi hands it over, and points at ids" (red before, green after). Gates: check 0, biome 0, vitest 0 (55 tests). Note: `require.resolve("@earendil-works/pi-ai")` fails (exports has only `import`); use `import.meta.resolve` or a static import — it is hoisted in the project's node_modules as a transitive dep of pi-coding-agent, not a declared dependency.

*Relevance: high*
*Context: pi-pretty-task: executing the approved id-removal prompt after Slice C*
*Tags: pi-pretty-task bg_wait ids pi-schema validation adr-0030*

---
*Observed: 2026-11-29T07:33:28.630Z*
