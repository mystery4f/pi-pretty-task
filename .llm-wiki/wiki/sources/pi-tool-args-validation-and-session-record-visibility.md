---
type: source
title: "pi tool args: stray params reach execute; nested codemode calls miss the session record"
status: insight
created: 2026-11-29
updated: 2026-11-29
slug: pi-tool-args-validation-and-session-record-visibility
---

# pi tool args: stray params reach execute; nested codemode calls miss the session record

Two facts verified on 2026-11-29 while removing the singular `id` from `pretty_task_bg_wait` ([[pi-pretty-task 交接v02-收尾状态]]).

**Validation passes undeclared arguments through.** pi validates tool arguments in `@earendil-works/pi-ai/dist/utils/validation.js` `validateToolArguments(tool, toolCall)` = `compile(tool.parameters, { coerce: true, unresolvedRefs: "reject" }).parse(...)`. With a typebox `Type.Object` (no `additionalProperties: false`) a stray `{ id: "bg-1" }` arrives in `execute` untouched; `"900"` for an `Integer` is coerced then rejected (`expected <= 600`); a single value is coerced into a one-item array; `null` in an optional field is dropped. Consequence: removing a parameter needs an explicit `"id" in params` refusal inside `execute`, and the `test/support/extension-harness.ts` `call()` alone cannot prove it (it calls `tool.execute` directly) — the test must run `validateToolArguments` first, as `test/integration/process-tasks.test.ts` "refuses a stray id exactly as pi hands it over" does.

**Session records only hold direct calls.** A `pretty_task_bg_*` call made inside a codemode script never appears in the session jsonl, so `scripts/wait-stats.mjs` undercounts: 6 nested waits left `ids` at 1, 2 direct calls raised it to 3. Count only direct calls when arguing from those numbers (note added to the script header).

Related: [[pi-pretty-task 交接v02-收尾状态]], [[sources/obs-2026-11-29-bg-wait-singular-id-removed-after-measuring-and-proving-pi-s]]



---
*Captured: 2026-11-29*

## Related

_Add links to related pages._
