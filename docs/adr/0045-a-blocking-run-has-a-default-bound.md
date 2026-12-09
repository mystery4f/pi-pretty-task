# 0045 — 阻塞等待有缺省上限，正在等的任务不重复唤醒

## 状态

已接受（2026-12-10）

## 背景

- 实测（2026-12-10，扫描 `~/.pi/agent/sessions/*.jsonl`）：最近 3 天 69 次 `pretty_task_bg_run` 只有 5 次带 `wait: true`（7%）；4 天内 16 次「先起、隔一步再 `bg_wait`」，耗时 0–159 秒、其中 15 次 ≤120 秒，几乎全是安装/构建，当时没有别的活。`WAIT_AFTER_RUN_NUDGE` 同期在 11 个会话里出现 27 次，模型读到后行为没有改变。
- [ADR-0027](0027-waitseconds-bounds-the-blocking-call.md) 的「缺省不设上限」把「等多久够」交给调用方估算，注入文本又要求 `waitSeconds = estimate + 60` 和四条前置条件；估不出来就退回异步，这是两步模式反复出现的机制原因。
- 有等待者时，任务结束仍会发一条 `task-finished` 通知：同期 58 次等待对应 58 次重复通知。等待的那次调用已经把结局交给模型，第二条只是噪音。

## 决策

- **`pretty_task_bg_run` 的 `wait: true` 在缺省 `waitSeconds` 时等待 120 秒。** `DEFAULT_HOLD_SECONDS` 放在 `limits.ts`，`parseHoldSeconds(undefined)` 返回 `120_000`；显式 `waitSeconds` 仍是 1–600 秒。到点行为不变：只结束这次等待，任务继续跑（ADR-0027）。
- **注入文本改成两条分支、去掉算术。** 结果就是下一步 → `wait: true`，这次调用直接回答结束结果或走到哪；本回合还有别的活要起 → 不传 `wait`，任务结束唤醒会话。`RUN_DESCRIPTION` 从「without waiting」改成两种出口，`wait` / `waitSeconds` 的参数描述同步说清缺省 120 秒。
- **正在等的任务结束时不再发 `task-finished` 通知。** `ProcessTasks.finish` 在 `settleWaiters` 之前记录 `awaited`，随 view 交给 `onFinish`；`src/index.ts` 只在没有等待者时调 `notifyTaskFinished`。等待到点、Esc 或快捷键释放后 `session.waiters` 已摘除，任务真正结束时仍照常通知。
- **量具随改动落地。** `test/unit/tool-text.test.ts` 的总量上限不变（15,700），本次总量 15,694；`test/integration/process-limits.test.ts` 钉住 120 秒缺省；`test/integration/completion-notice.test.ts` 钉住「等待交付后不重复通知」与「等待到点后仍通知」。

## 后果

- 估错只会让这次调用先返回一次（附「走到哪了」与 Follow/Stop 行），任务不受影响，结束仍会唤醒；长任务不再需要估 `estimate + 60`。
- 无等待者时的通知行为不变：终止、失败、被杀的结局仍各发一条。
- 上限仍是 600 秒；120 秒只是缺省值，调用方可以用 `waitSeconds` 显式覆盖。

## 相关

- [ADR-0025](0025-blocking-run-waits-inside-the-call.md)：阻塞调用的骨架
- [ADR-0027](0027-waitseconds-bounds-the-blocking-call.md)：`waitSeconds` 参数；本文取代其「缺省不设上限」一条
- [ADR-0028](0028-the-run-choice-rule-ships-with-the-plugin.md)：规范随插件注入
- [ADR-0032](0032-usage-spec-is-a-system-prompt-section.md)：三层文本归属
