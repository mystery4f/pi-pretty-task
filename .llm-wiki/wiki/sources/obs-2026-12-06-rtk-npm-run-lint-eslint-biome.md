---
type: source
title: "Observation: rtk 把 npm run lint 改写为 ESLint 包装器，biome 仓库里输出变假报错"
tags:
  - rtk
  - biome
  - lint
  - tooling
  - device
status: observation
created: 2026-12-06
updated: 2026-12-06
slug: obs-2026-12-06-rtk-npm-run-lint-eslint-biome
relevance: high
observed_at: 2026-12-06T10:18:13.257Z
source_context: 处理复盘建议：定位 npm run lint 输出被替换的问题
---

# ⭐ Observation: rtk 把 npm run lint 改写为 ESLint 包装器，biome 仓库里输出变假报错

本机 rtk 把 `npm run lint` 改写为 `rtk lint`，而 `rtk lint` 是 ESLint 包装器（npx eslint --format json）。在 biome 仓库里它拿到空输出，于是命令输出被替换成 `ESLint output (JSON parse failed: EOF while parsing a value at line 1 column 0)`，虽然退出码仍正确。修法：在 `~/.pi/agent/extensions/rtk.ts` 的 tool_call 处理器里拒绝以 `rtk lint` 开头的改写，命令按原文执行。验证：修好后 `npm run lint` 直接打印 biome 报告。

*Relevance: high*
*Context: 处理复盘建议：定位 npm run lint 输出被替换的问题*
*Tags: rtk biome lint tooling device*

---
*Observed: 2026-12-06T10:18:13.257Z*
