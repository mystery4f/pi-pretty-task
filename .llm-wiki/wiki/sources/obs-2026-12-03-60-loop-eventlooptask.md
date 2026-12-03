---
type: source
title: "Observation: #60 设计定稿：事件 loop 是第三子类 EventLoopTask"
tags:
  - pi-pretty-task
  - adr
  - design
  - event-loop
status: observation
created: 2026-12-03
updated: 2026-12-03
slug: obs-2026-12-03-60-loop-eventlooptask
relevance: high
observed_at: 2026-12-03T04:09:55.294Z
source_context: "pi-pretty-task #60 事件驱动 loop 设计定稿"
---

# ⭐ Observation: #60 设计定稿：事件 loop 是第三子类 EventLoopTask

pi-pretty-task #60 设计定稿（2026-12-03 老板逐条答过九问，不做代码实现）：外部事件触发落成第三子类，不是 PromptLoopTask 上的字段。`EventLoopTask extends Omit<LoopBase, "schedule">`，`kind: "event-loop"`、`trigger: {source, key?}`、prompt/guard/refusals/iterations；`schedule` 从类型剥掉而非放宽成可选；30 秒地板（MIN_FIRE_GAP_MS=30_000，src/tasks/loop/loop-tasks.ts:399）与 maxFires/expiresAt 照旧继承。`PromptLedLoop` interface 抽两支共有的 prompt/promptWarning/guard/consecutiveRefusals/lastGuardRefusal/droppedIterations/iterations。id 前缀新开 `ev-`（src/tasks/base/task-sessions.ts:66-69），store 5 → 6（src/tasks/base/task-store.ts:46），Task 联合加第五臂（src/tasks/base/task.ts:373）。创建与武装各开独立工具：`pretty_task_loop_create_event`、`pretty_task_loop_arm`、`pretty_task_loop_disarm`，工具数 11 → 14，`PROMPT_TEXT_LIMIT`（test/unit/tool-text.test.ts:31）按实测抬而不是删旧句。监听状态不进记录，一张「会话 × source」watch 表由同会话订阅者共享；租约 `$PI_CODING_AGENT_DIR/pretty-task/sources/<id>.lease` 存 {sessionId, pid, heartbeatAt}，pid 不在或心跳超 90 秒算陈旧可接管，续租挂在已有 pump 定时器（src/index.ts:675）心跳 30 秒；同 sessionId 回来恢复监听但启动前积压一律跳过并报数。前台三轮被推翻的过程记在 ADR-0036 的修订记录里：第一版字段、第二版「事件只是提前档期」、第三版第三子类。落盘位置 docs/adr/0036-a-trigger-source-is-armed-per-session.md + 索引页第 62 行，commit 34a1ba4 / f54ddec（PR #67，未合并、未发版）。

*Relevance: high*
*Context: pi-pretty-task #60 事件驱动 loop 设计定稿*
*Tags: pi-pretty-task adr design event-loop*

---
*Observed: 2026-12-03T04:09:55.294Z*
