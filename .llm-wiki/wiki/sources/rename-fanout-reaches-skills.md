---
type: source
title: A settings key rename must reach the pi-plugin skills
status: insight
category: process
created: 2026-12-10
updated: 2026-12-10
slug: rename-fanout-reaches-skills
---

# A settings key rename must reach the pi-plugin skills

When pi-pretty-task's settings reset key moved from `alt+x` to `alt+r`, the rename reached `src/`, tests, README, ADRs and the wiki index — but not the two pi-plugin skills updated earlier in the same session. `~/.agents/skills/pi-plugin-tools/SKILL.md:75` and `~/.agents/skills/pi-plugin-ui/reference/panel.md:92,110` still say `alt+x` (found 2026-12-11 by `grep -rn "alt+x"`).

Lesson: a key or API rename in this project must include the reference skills that document it, even though they live outside the repo. The project memory lists nine in-repo rename sites; the skill files are a tenth. Grep the old spelling across `~/.agents/skills` before declaring the rename done.

*Category: process*

---
*Captured: 2026-12-10*

## Related

_Add links to related pages._
