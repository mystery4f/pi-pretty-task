---
type: source
title: "Observation: 链重启用例的偶发失败与落盘等待的修正"
tags:
  - pi-pretty-task
  - ci
  - flaky-test
  - persistence
  - atomic-write
status: observation
created: 2026-12-10
updated: 2026-12-10
slug: obs-2026-12-10-chain-restart-disk-wait
relevance: high
observed_at: 2026-12-10T10:13:07.216Z
source_context: 修复 ubuntu 偶发失败的链重启集成用例
---

# ⭐ Observation: 链重启用例的偶发失败与落盘等待的修正

ubuntu CI run 48518629954 在 `test/integration/chain-tasks.test.ts:305` 失败：重启后读到的链是 `interrupted`（期望 `completed`）。本机同一用例连跑 25 次全绿，windows 作业绿，重跑该 run 两个作业都绿。根因未复现，但查出一个测试设计缺陷：用例原本靠"结束通知已发出"推断"记录已落盘"，而 `TaskStore.save` 是尽力而为——重试耗尽后静默丢弃一代（`src/tasks/base/task-store.ts:264-300` 的 `writeGeneration` catch 分支 `return`），所以通知只能证明"尝试过写"。修复（ec478ec）：改为轮询 `sessions.read(scope)` 看到磁盘上链为 `completed` 再模拟重启，与 `process-tasks.test.ts:274`、`completion-notice.test.ts:261`、`events.test.ts:240` 同一手法；若再复现，失败的会是"等待链的最终记录落盘"这个具名等待而不是三行后的断言。顺带开票 #77：所有原子写共用一个 `<target>.tmp`，ADR-0046 让同一个记录文件有两个写者在世（旧 hub 的 drain + 接管后的 hub），共用临时名会让一次彻底成功的写静默丢一代。

*Relevance: high*
*Context: 修复 ubuntu 偶发失败的链重启集成用例*
*Tags: pi-pretty-task ci flaky-test persistence atomic-write*

---
*Observed: 2026-12-10T10:13:07.216Z*
