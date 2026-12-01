---
type: source
title: "Observation: pi-pretty-task #40 验收第 4 条被 b25f512 的重命名取代，不加 shim"
tags:
  - pi-pretty-task
  - issue-40
  - panel
  - refactor
  - shim
  - superseded
status: observation
created: 2026-12-01
updated: 2026-12-01
slug: obs-2026-12-01-pi-pretty-task-40-4-b25f512-shim
relevance: medium
observed_at: 2026-12-01T17:04:02.366Z
source_context: "Closing out issue #40 and explaining acceptance line 4 to the user"
---

# 🔍 Observation: pi-pretty-task #40 验收第 4 条被 b25f512 的重命名取代，不加 shim

issue #40「Split the panel by responsibility」验收第 4 条要求 LIST_KEYS / PANEL_FILTERS / DEFAULT_PANEL_FILTER 仍可从 src/ui/tasks-panel.ts 导入。实测 b25f512（2026-11-16，开票当天）是一次重命名：src/ui/tasks-panel.ts => src/ui/panel/tasks-panel.ts，同 commit 把 src/ui/tasks-command.ts、test/integration/tasks-command.test.ts、test/unit/readme-keys.test.ts、test/unit/tasks-panel.test.ts 的 import 一并改到 panel/*（9 文件 30+/30-）。今天 main 上三个常量定义在 src/ui/panel/keys.ts:16 与 src/ui/panel/model.ts:292/299，导入者是 src/ui/panel/list.ts:24、src/ui/panel/navigation.ts:11 和三个单测；旧路径无任何导入者。决定：不按票面加 src/ui/tasks-panel.ts 再导出 shim（会是零导入者的死代码），在 issue 评论里按「superseded by b25f512」说明，关不关由用户定。2026-12-02 四个 commit e7bac5a / 6d53c64 / 4fafe4c / 17db4a2 已推到 origin/main；src/ui/panel/ 最大文件 tasks-panel.ts 581 行；npm run check / lint / test 各 exit 0。

*Relevance: medium*
*Context: Closing out issue #40 and explaining acceptance line 4 to the user*
*Tags: pi-pretty-task issue-40 panel refactor shim superseded*

---
*Observed: 2026-12-01T17:04:02.366Z*
