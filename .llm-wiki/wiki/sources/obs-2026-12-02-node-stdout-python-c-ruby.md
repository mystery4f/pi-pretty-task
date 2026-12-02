---
type: source
title: "Observation: Node 不缓冲 stdout，块缓冲只有 Python/C/Ruby 这类运行时"
tags:
  - pi-pretty-task
  - buffering
  - node
  - python
  - adr-0034
status: observation
created: 2026-12-02
updated: 2026-12-02
slug: obs-2026-12-02-node-stdout-python-c-ruby
relevance: medium
observed_at: 2026-12-02T09:21:15.507Z
source_context: 验证 ADR-0034（子进程默认 PYTHONUNBUFFERED=1）后的跨语言缓冲对照
---

# 🔍 Observation: Node 不缓冲 stdout，块缓冲只有 Python/C/Ruby 这类运行时

ADR-0034 的对照实验（2026-12-02，本机实测）：Node 写管道不攒缓冲——`.tmp/probe_node.mjs` 每 1 秒 `console.log`，通过 `pretty_task_bg_run` 启动后第 2.0 秒输出文件已有 24 B（两行），10 秒结束共 10 行。

同一天 Python 对照（修前）：`python probe.py` 运行中 0 B、结束才一次写 261 B；修后（`PYTHONUNBUFFERED=1` 由 `CHILD_ENV_DEFAULTS` 注入）第 8.6 秒已 9 行、216 B。

结论：这类「日志在运行中为空」的现象只出现在块缓冲的运行时——Python（已用环境变量兜住）、C 的 stdout（重定向时全缓冲 4 KB，需 `setvbuf`/`fflush`）、Ruby（需 `$stdout.sync = true`）、Java `System.out`（需 flush）。Node / Go / bash / PHP CLI 直接写，不受影响。C 与 Ruby 没有等价环境变量，只能改代码，因此不做命令文本启发式（与 ADR-0034 的拒绝理由一致）。

*Relevance: medium*
*Context: 验证 ADR-0034（子进程默认 PYTHONUNBUFFERED=1）后的跨语言缓冲对照*
*Tags: pi-pretty-task buffering node python adr-0034*

---
*Observed: 2026-12-02T09:21:15.507Z*
