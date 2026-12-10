---
type: source
title: "Observation: reload_runtime 两次重载真机验收 #70 detach 与默认交接"
tags:
  - pi-pretty-task
  - reload_runtime
  - onReload
  - acceptance
status: observation
created: 2026-12-10
updated: 2026-12-10
slug: obs-2026-12-10-reload-runtime-两次重载真机验收-70-detach-与默认交接
relevance: high
observed_at: 2026-12-10T12:43:41.235Z
source_context: "#70 onReload 真机验收"
---

# ⭐ Observation: reload_runtime 两次重载真机验收 #70 detach 与默认交接

2026-12-10 真机验收（会话 01a25fc0-7651-742a-80aa-dcb2ba2cf286）：用 reload_runtime 工具连续重载两次，等价 /reload。(1) 默认交接：bg-1jwfz（sleep 400）跨两次重载保持 running，最终由 bg_kill 收尾 killReason=user。(2) onReload detach：bg-3kw8d 记录带 onReload:"detach"，重载后落 status=killed、killReason=shutdown、error="ended at reload: the task asked not to survive one (onReload: detach)"，pid 已死，新载未认领。两个重载都没弄丢会话工具，说明 reload_runtime 是验证 #70/#76 的可用手段（无 keypress 也可）。记录文件 .pi/tasks/<session>/tasks.json。

*Relevance: high*
*Context: #70 onReload 真机验收*
*Tags: pi-pretty-task reload_runtime onReload acceptance*

---
*Observed: 2026-12-10T12:43:41.235Z*
