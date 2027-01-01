---
type: source
title: 折叠 Wake sources 后入口藏在页脚 w 键
status: insight
category: ux
created: 2027-01-01
updated: 2027-01-01
slug: collapsed-wake-sources-discoverability
---

# 折叠 Wake sources 后入口藏在页脚 w 键

ADR-0075 把面板列表页的 Wake sources 多行明细折叠成一行汇总（`Wake sources N · M listening`）后，入口只在页脚提示 `w source`；用户 reload 后直接问“改完这个 sources 改动在哪里，面板中在哪里看”，说明折叠后的可发现性不足。逐源明细/`Tab` 切换仍在 `w` 来源页（`src/ui/panel/navigation.ts`），但面板列表页本身没有显式“按 w 查看来源”的引导。后续做面板视觉收缩时，涉及把整块功能收到快捷键后面，应同时在列表页给内联入口提示（或在 README/quick guide 突出说明），并让用户验收时看一眼真实面板。

*Category: ux*

---
*Captured: 2027-01-01*

## Related

_Add links to related pages._
