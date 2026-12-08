---
type: source
title: "Observation: README 不再写环境变量配置，configuration.md 保留为历史参考"
tags:
  - pi-pretty-task
  - readme
  - configuration
  - env-vars
status: observation
created: 2026-12-08
updated: 2026-12-08
slug: obs-2026-12-08-readme-不再写环境变量配置-configuration-md-保留为历史参考
relevance: medium
observed_at: 2026-12-08T16:51:03.195Z
source_context: 更新 pi-pretty-task 的 README 配置章节
---

# 🔍 Observation: README 不再写环境变量配置，configuration.md 保留为历史参考

用户决定（2026-12-09，pi-pretty-task）：README 的 Configuration 一节不再出现环境变量配置方式——四层解析改成「设置只住在 pretty-task.json 两个文件」，表格删掉 `/ PI_PRETTY_TASK_*` 列与「无环境变量」标注，正文三处裸环境变量改成配置文件键名（adoptForeground、foregroundTimeoutSeconds、maxRunningTasks、notify）。docs/configuration.md 里 29 处 PI_PRETTY_TASK_* 明确保留，作为十个老变量的历史兼容参考；未来不再新增任何环境变量，所有新设置只进 pretty-task.json（与仓库 AGENTS.md 的 frozen 规则一致）。验证：biome check 退出码 0，readme 相关测试 2 文件 9 用例全过。

*Relevance: medium*
*Context: 更新 pi-pretty-task 的 README 配置章节*
*Tags: pi-pretty-task readme configuration env-vars*

---
*Observed: 2026-12-08T16:51:03.195Z*
