---
type: source
title: "Observation: pi-pretty-task 用 .githooks 在提交前跑 lint"
tags:
  - pi-pretty-task
  - hooks
  - lint
  - ci
  - guardrail
status: observation
created: 2026-12-06
updated: 2026-12-06
slug: obs-2026-12-06-pi-pretty-task-githooks-lint
relevance: medium
observed_at: 2026-12-06T10:18:13.258Z
source_context: 处理复盘建议：增加 pre-commit 钩子
---

# 🔍 Observation: pi-pretty-task 用 .githooks 在提交前跑 lint

pi-pretty-task 新增提交前护栏：`.githooks/pre-commit` 跑 `npm run lint`（约 200ms），`package.json` 的 `prepare` 执行 `git config core.hooksPath .githooks` 完成安装。动机：提交 2980f33 带着未格式化的 `scripts/tool-text.mjs` 进了 main，第一个发现的是五分钟后的 CI（verify 两个平台都在 `Run npm run lint` 失败），而当时已经基于它发了版。

*Relevance: medium*
*Context: 处理复盘建议：增加 pre-commit 钩子*
*Tags: pi-pretty-task hooks lint ci guardrail*

---
*Observed: 2026-12-06T10:18:13.258Z*
