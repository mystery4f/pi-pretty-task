---
type: source
title: Reserve the settings detail block height so the panel does not jitter
status: insight
category: design
created: 2026-12-10
updated: 2026-12-10
slug: settings-detail-reserved-height
---

# Reserve the settings detail block height so the panel does not jitter

The `/tasks` settings page (`src/ui/panel/settings-view.ts`) renders the selected row's detail inline under it. Its content varies: a wrapped summary is 1–2 lines, then the origin line, the four-layer values line, and an optional `⚠ <env> is set in process.env` warning — 3 to 5 lines depending on the row. Because `panel.frame` sizes the box to its body, moving the cursor resized the panel and a warning made the height jump.

Fix: `const DETAIL_LINES = 5` and `while (lines.length < DETAIL_LINES) lines.push("")` at the end of `renderSettingDetail`. Five lines hold the widest case (two summary lines, origin, layers, warning), so the warning lands in a reserved slot instead of growing the frame. Verified by user request 2026-12-11; commit `bd5908c`; `docs/preview-frames.txt` grew 489 → 490 lines and `npm run preview:check` stayed green.

Pattern worth reusing: any inline detail block that can gain a warning line should reserve its maximum height.

*Category: design*

---
*Captured: 2026-12-10*

## Related

_Add links to related pages._
