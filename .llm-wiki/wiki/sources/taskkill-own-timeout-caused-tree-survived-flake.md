---
type: source
title: 测试抖动根因：taskkill 自身 5 秒超时
status: insight
category: bugfix
created: 2026-11-30
updated: 2026-11-30
slug: taskkill-own-timeout-caused-tree-survived-flake
---

# 测试抖动根因：taskkill 自身 5 秒超时

pi-pretty-task 的进程树终止族测试（process-stop / process-tasks / chain-tasks / bg-run-blocking）长期随机红，报 `expected 'tree-survived' to be 'stopped'` 或 30s 超时。曾以为是并行负载，用 `maxWorkers` 从 6 降到 3；实测 `maxWorkers=2` 仍会红，降并发不是解药。

真正的根因在 `src/tasks/process/supervisor.ts`：`TASKKILL_TIMEOUT_MS` 原本是 5000，而在这台 Windows 机器上强制 `taskkill /T /F` 结束一棵 node 树实测要 3.8–6.7 秒。helper 被自己的超时截断，树没死，停止于是回答 `tree-survived`——一个更慢但会成功的 kill 被误报成失败。

探针证据（`.tmp/probe-stop.mjs`，直接跑 `dist` 的 `startProcess` + `stop({graceMs:20, confirmMs:15000})` 五轮）：
- 改前：四轮 `stopped` 但耗时 3839/3968/6657/4133ms，第五轮 `tree-survived`，`tookMs: 22743`，`detail: "Command failed: C:\\WINDOWS\\System32\\taskkill.exe /PID 3216 /T /F"`。
- 改后（`TASKKILL_TIMEOUT_MS = 20_000`）：五轮全 `stopped`，4234/4725/4321/5042/5136ms。

修复要点：只把 helper 的上限从 5s 抬到 20s，`KILL_GRACE_MS`/`KILL_CONFIRM_MS` 不动——确认窗口只在 taskkill 返回之后才开始计时，覆盖的是「返回后树还没消失」的余量，不需要跟着抬。测试侧另有一处独立的坑：确认窗口是上界，测试里放宽它（`TEST_KILL_CONFIRM_MS = 15_000`）不会让通过的用例变慢，但真实 stop 的用例会变慢，两条真停树的用例因此显式声明 `90_000` 超时。

教训：一条「偶发树没死」的断言，先量一下终止工具自己花了多久，再怀疑负载。把 helper 的超时当成无限成本，会让真正的失败被伪装成环境噪声，连续四轮全量红灯被记成「已知抖动」。

关联：[[syntheses/pi-pretty-task-文档索引]]


*Category: bugfix*

---
*Captured: 2026-11-30*

## Related

_Add links to related pages._
