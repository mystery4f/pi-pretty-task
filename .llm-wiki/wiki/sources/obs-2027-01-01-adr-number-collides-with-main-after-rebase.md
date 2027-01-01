---
type: source
title: "Observation: ADR number collides with main after rebase"
tags:
  - git
  - rebase
  - adr
  - pi-dual-mem
  - docs
  - check
status: observation
created: 2027-01-01
updated: 2027-01-01
slug: obs-2027-01-01-adr-number-collides-with-main-after-rebase
relevance: medium
observed_at: 2027-01-01T06:53:45.032Z
source_context: Reviewing and merging pi-dual-mem fix/upsert-partial
---

# 🔍 Observation: ADR number collides with main after rebase

Rebasing a feature branch that adds docs/adr/NNNN-*.md onto a moved main can collide with an ADR number already used on main (pi-dual-mem: branch ADR-0127 collided with main's 0127-one-trigger-request-store.md; check:docs fails with "ADR numbers are repeated"). Fix: git mv to the next free number, update the title line, skills/ references and docs/agent-entry.md ADR range, amend, re-run check:docs.

*Relevance: medium*
*Context: Reviewing and merging pi-dual-mem fix/upsert-partial*
*Tags: git rebase adr pi-dual-mem docs check*

---
*Observed: 2027-01-01T06:53:45.032Z*
