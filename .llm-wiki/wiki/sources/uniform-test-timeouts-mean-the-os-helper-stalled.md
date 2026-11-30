---
type: source
title: Uniform 35 s test timeouts were a stalled taskkill, not a code regression
status: insight
created: 2026-11-30
updated: 2026-11-30
slug: uniform-test-timeouts-mean-the-os-helper-stalled
---

# Uniform 35 s test timeouts were a stalled taskkill, not a code regression

A whole test file went from 7 green to 6 red at a uniform **35 s per case**, and each case reported `Test timed out in 30000ms`. Nothing in the repository changed in a way that touches process spawning, so the first hypothesis (parallel load, too many workers) was wrong twice over — the uniform duration rules out contention, which produces scattered times.

The control measurement that settles it in two minutes, run from a shell, no test suite involved:

- `taskkill /PID 999998 /F` — a pid that does not exist. Expected: instant failure. Measured: **62,570 ms**, error 「由于超时时间已过而无法加载用户配置」.
- `tasklist` — **55,061 ms** once, **120,022 ms** the next time (killed by the 120 s `execSync` timeout).
- `taskkill /?` — 117 ms, and `cmd /c exit` 191 ms, `where node` 649 ms: the machine and the process-creation path are healthy, only the two Windows process-management helpers stall.

So a stop path whose every step calls `taskkill` cannot finish inside a 30 s test timeout, and no amount of worker tuning, worker count or test restructuring helps. A uniform per-case duration equal to (timeout + ~5 s teardown) is the signature: the budget is being exhausted by something fixed, and the fixed thing here lives outside the code under test.

Diagnosis order this suggests for the next "the suite got slow" report: time a no-op invocation of the external tool the slow tests depend on, then a no-op shell, then a unit-only run. That separates OS from code before any authoring work.




---
*Captured: 2026-11-30*

## Related

_Add links to related pages._
