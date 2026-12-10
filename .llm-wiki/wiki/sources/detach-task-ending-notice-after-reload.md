---
type: source
title: A detach task's ending must not notify the next load
status: insight
category: bugfix
created: 2026-12-10
updated: 2026-12-10
slug: detach-task-ending-notice-after-reload
---

# A detach task's ending must not notify the next load

pi-pretty-task `endForReload` stops `onReload: "detach"` tasks with killReason `shutdown`. `ProcessTasks.finish()` dispatches the ending through `void this.persist(...).then(onFinish)`, so on a slow kill (Windows) the dispatch can land after the next load starts. `sendNotice` stashes a notice while `live = false` and the parked slot is defined, and the arriving load flushes parked notices — so the notice surfaced in a session that never owned the task and failed `test/integration/reload-handover.test.ts:145` (`expect(second.messages).toEqual([])`).

Fix: in `src/entry/endings.ts` `dispatchEnding`, skip `notifyTaskFinished` when `view.task.killReason === "shutdown"` — a reload-killed detach task has no session left to tell. A blocking call's `awaited` flag already suppresses its own notice for a different reason.

Evidence: verify run 48603228929 failed `verify (windows-latest)` twice on the same test; commit `c349397` made windows-latest green while the settings-only commit before it had passed by timing. Related: [[concepts/重启安全-orphaned-迭代收尾]], ADR-0046.

*Category: bugfix*

---
*Captured: 2026-12-10*

## Related

_Add links to related pages._
