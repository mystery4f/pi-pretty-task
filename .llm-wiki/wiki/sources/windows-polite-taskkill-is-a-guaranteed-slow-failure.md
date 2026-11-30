---
type: source
title: Windows console trees refuse a polite taskkill after 12 to 41 seconds
status: insight
created: 2026-11-30
updated: 2026-11-30
slug: windows-polite-taskkill-is-a-guaranteed-slow-failure
---

# Windows console trees refuse a polite taskkill after 12 to 41 seconds

On Windows, `taskkill /PID <pid> /T` without `/F` asks each process in the tree to close. A console program has no window to receive that request, so the call cannot succeed — but it does not fail fast either. Measured on this machine for one `node` child: **12,274 ms** on an idle box and **41,607 ms** on a loaded one, both ending in exit 255 with 「只能强制终止此进程(带 /F 选项)」. The forced form `taskkill /PID <pid> /T /F` took **3,507 ms** idle and **23,826 ms** loaded, exit 0.

Consequences for a stop path that runs politely first:

- The polite phase is not a cheap courtesy on Windows, it is a 12–41 s charge every stop pays before anything can die. A stop that awaited it turned a 3.5 s kill into a 15 s one, and the process-tree test family (process-stop, chain-tasks, bg-run-blocking) went red in every full-suite run.
- Anything that bounds the helper (`execFile` timeout) must exceed the *forced* helper's real duration on a loaded machine (24 s measured here), or the helper is killed, the tree outlives it, and the stop answers `tree-survived` for a tree a slower taskkill would have cleared. See [[sources/taskkill-own-timeout-caused-tree-survived-flake]].
- The fix that held: on win32 skip the polite helper entirely and spend the grace window polling for the tree to disappear instead (`waitForTreeGone`, `KILL_POLL_MS = 50`), then force. A command that ends on its own is still never terminated under the grace. POSIX keeps SIGTERM-first, where the polite signal is a real mechanism.
- The helper is only ever *raced*, not awaited: `settle()` exposes `now()` so a phase that ran out of time reads what the helper has said so far and moves on. Waiting for a helper to finish talking is how a 5 s ceiling became a red suite.




---
*Captured: 2026-11-30*

## Related

_Add links to related pages._
