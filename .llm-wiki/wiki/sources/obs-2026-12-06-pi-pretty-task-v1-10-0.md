---
type: source
title: "Observation: pi-pretty-task v1.10.0 发布：点分快捷键与按键录制"
tags:
  - release
  - pi-pretty-task
  - npm
  - 1.10.0
  - adr-0039
status: observation
created: 2026-12-06
updated: 2026-12-06
slug: obs-2026-12-06-pi-pretty-task-v1-10-0
relevance: high
observed_at: 2026-12-06T10:18:13.258Z
source_context: 发布 v1.10.0
---

# ⭐ Observation: pi-pretty-task v1.10.0 发布：点分快捷键与按键录制

pi-pretty-task v1.10.0 已发布并上 npm：包含 ADR-0039（点分快捷键路径、设置页四组、按键录制）、Windows 测试修复、publish 对已发布版本跳过、pre-commit 钩子。证据：CI `ff38fd1` 的 windows-latest 与 ubuntu-latest 全 success，release v1.10.0 已建，publish 任务 success，`npm view pi-pretty-task version` = 1.10.0。升级方注意：旧的 `tasksShortcut` / `releaseShortcut` 会被拒绝，报错指出改成 `shortcuts.tasks` / `shortcuts.release`。

*Relevance: high*
*Context: 发布 v1.10.0*
*Tags: release pi-pretty-task npm 1.10.0 adr-0039*

---
*Observed: 2026-12-06T10:18:13.258Z*
