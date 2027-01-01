---
type: source
title: "Observation: tree-phase 3.0：段首换视角、段表标停不停"
tags:
  - tree-phase
  - navigate-tree
  - skill
status: observation
created: 2027-01-01
updated: 2027-01-01
slug: obs-2027-01-01-tree-phase-3-0-段首换视角-段表标停不停
relevance: medium
observed_at: 2027-01-01T20:49:47.237Z
source_context: 优化 tree-phase 技能
---

# 🔍 Observation: tree-phase 3.0：段首换视角、段表标停不停

pi-tree-navigator 的 rewind 支撑 tree-phase 的「plan 完回到锚点再开票」用法：rewindTo 选段首锚点（不是更早的 start），newLabel 作下一段起点，summaryFocus ≥20 字符随 rewind 提交，总结轮固定 5 段（## Goal / Constraints & Preferences / Progress / Key Decisions / Next Steps，约 4000 字符内），Next Steps 第一条前 200 字被引用为下一段首句。rewind 省不到 4000 token、锚点满（本机 maxAnchors=30）、重名都会被拒。tree-phase SKILL.md 已升到 3.0：新增「每段怎么开头（换视角）」段首三条、段表增加「视角」和「停不停」两列、「停」点后用户说 go 即放行不再二次确认、硬规则只保留工具约束并单独成节、交接单区分 summaryFocus 与总结轮 5 段。lint-skills 与 skill-check 均 0 FAIL。

*Relevance: medium*
*Context: 优化 tree-phase 技能*
*Tags: tree-phase navigate-tree skill*

---
*Observed: 2027-01-01T20:49:47.237Z*
