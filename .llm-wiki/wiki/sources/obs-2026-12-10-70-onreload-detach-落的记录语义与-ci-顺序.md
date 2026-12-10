---
type: source
title: "Observation: #70 onReload detach 落的记录语义与 CI 顺序"
tags:
  - pi-pretty-task
  - reload
  - onReload
  - tool-text
  - preview-fixtures
status: observation
created: 2026-12-10
updated: 2026-12-10
slug: obs-2026-12-10-70-onreload-detach-落的记录语义与-ci-顺序
relevance: high
observed_at: 2026-12-10T12:29:56.808Z
source_context: "处理评审票 #70/#75 与收尾"
---

# ⭐ Observation: #70 onReload detach 落的记录语义与 CI 顺序

pi-pretty-task #70（52beba1）：bg_run 新增 onReload: handover|detach。detach 在 session_shutdown 的 reload 分支、park 之前调用 ProcessTasks.endForReload()，走 stopRecord({reason:"shutdown"})，记录落 status=killed、killReason=shutdown、error="ended at reload: ..."（库内 stopped 专指未启动就结束）。只把 detach 写进记录，默认不写；链步骤经 QueueStepInput(Omit<…>) 自动继承。工具文本预算 15,700：加参数后 16,133，压缩 template/after/env/wait/shell/name/cwd/waitSeconds/onReload 描述到 15,696，并把 tool-text.test 的 draft 价格从 17,973 改到 17,975。另修 scripts/preview fixtures 的 waiting() 遗漏（3d6d843），此前 #71 把 PanelSource.foreground 换掉后 main 上 preview:check 一直红（4c07d0b CI 两个 OS 都挂在这一步）。

*Relevance: high*
*Context: 处理评审票 #70/#75 与收尾*
*Tags: pi-pretty-task reload onReload tool-text preview-fixtures*

---
*Observed: 2026-12-10T12:29:56.808Z*
