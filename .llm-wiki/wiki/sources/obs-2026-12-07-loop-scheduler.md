---
type: source
title: "Observation: 命名决策：loop 一名保留，不改 scheduler"
tags:
  - naming
  - loop
  - scheduler
  - adr
  - design
status: observation
created: 2026-12-07
updated: 2026-12-07
slug: obs-2026-12-07-loop-scheduler
relevance: medium
observed_at: 2026-12-07T01:35:44.143Z
source_context: 画 pi-pretty-task 架构图时讨论命名
---

# 🔍 Observation: 命名决策：loop 一名保留，不改 scheduler

pi-pretty-task 命名决策（2026-12-07，用户确认）：保留 loop 系列（pretty_task_loop_*、LoopTasks、prompt-loop/cmd-loop kind）。理由：scheduler 只覆盖"按时间表派活"，而 loop 还承担 guard、prompt 文件、Iteration 审计、maxFires/退避，且 #60 的事件驱动唤醒（ADR-0036 trigger source）没有时间表，叫 scheduler 会立刻变成错名。代码内语义：loop = recurring wake，每次 fire = 一次 wake；与 agent 的执行循环（agent loop）只是词面碰撞。缓解只在描述层：工具描述与 <pretty-task> 段写 "a loop is a recurring wake, not the agent loop"。未执行任何重命名。

*Relevance: medium*
*Context: 画 pi-pretty-task 架构图时讨论命名*
*Tags: naming loop scheduler adr design*

---
*Observed: 2026-12-07T01:35:44.143Z*
