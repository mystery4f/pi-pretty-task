---
type: source
title: "Observation: pi-pretty-task summary widget framed and clickable"
tags:
  - pi-pretty-task
  - widget
  - adr
status: observation
created: 2026-12-19
updated: 2026-12-19
slug: obs-2026-12-19-pi-pretty-task-summary-widget-framed-and-clickable
relevance: medium
observed_at: 2026-12-19T15:17:09.491Z
source_context: 优化 pi-pretty-task 状态摘要 widget 边框与点击查看明细
---

# 🔍 Observation: pi-pretty-task summary widget framed and clickable

pi-pretty-task 摘要 widget 升级为带圆角边框的 SummaryWidget 组件（ADR-0051，参考 pi-dual-mem 的 panel-widget）：上方 `╭─ pretty-task ─…╮` / 内容行 / `╰─╯`，1 列左右边距，窄终端自动退回纯文本；左键点击切换展开最近 8 条任务明细（复用 panel 格式化与顺序），展开状态保存在 createExtension 的 summaryState，`/tasks` 面板关闭重绘也保留。新增 src/ui/summary-widget.ts、单元测试 test/unit/summary-widget.test.ts 与集成测试；preview-status.png / preview.gif 已重新生成。check、lint、923 项测试、preview:check 全绿。

*Relevance: medium*
*Context: 优化 pi-pretty-task 状态摘要 widget 边框与点击查看明细*
*Tags: pi-pretty-task widget adr*

---
*Observed: 2026-12-19T15:17:09.491Z*
