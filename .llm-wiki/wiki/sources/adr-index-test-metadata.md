---
type: source
title: 新增 ADR 的元数据门
status: insight
category: docs
created: 2026-12-28
updated: 2026-12-28
slug: adr-index-test-metadata
---

# 新增 ADR 的元数据门

`test/unit/adr-index.test.ts` 有两条容易漏的门：`:52` 要求每个 ADR 含 `## 状态` 且带 `已接受（YYYY-MM-DD）`（正则 `已接受（(\d{4}-\d{2}-\d{2})）`）；`:77` 要求 `.llm-wiki/wiki/syntheses/pi-pretty-task-文档索引.md` 的 frontmatter `updated` 日期不早于最新 ADR 的接受日期。新增 ADR-0066 时漏了 `## 状态` 且索引仍为 `updated: 2026-12-28`，导致全量测试失败；修复为补 `## 状态` 并把索引改到 `2026-12-29`。

*Category: docs*

---
*Captured: 2026-12-28*

## Related

_Add links to related pages._
