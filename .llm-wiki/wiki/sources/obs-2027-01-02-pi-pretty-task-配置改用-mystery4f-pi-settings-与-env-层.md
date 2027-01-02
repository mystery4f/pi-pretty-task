---
type: source
title: "Observation: pi-pretty-task 配置改用 @mystery4f/pi-settings 与 env 层"
tags:
  - pi-pretty-task
  - pi-settings
  - schema
  - config
status: observation
created: 2027-01-02
updated: 2027-01-02
slug: obs-2027-01-02-pi-pretty-task-配置改用-mystery4f-pi-settings-与-env-层
relevance: medium
observed_at: 2027-01-02T07:51:14.066Z
source_context: Migrating pi-pretty-task config runtime to shared pi-settings
---

# 🔍 Observation: pi-pretty-task 配置改用 @mystery4f/pi-settings 与 env 层

pi-pretty-task 已把配置运行态从手写遍历迁到 @mystery4f/pi-settings（commit 9fdb3d8）：schema properties.settings 增加 x-groups（6 组，顺序/标题/页签），settings-schema.ts 改用 readSettingsSchema(schema.properties.settings, { controls: ["shortcut"] })，defaultSettingsLayer 从 leaf.default 派生（快捷键仍由 defaultShortcutKeyIds），6 个平台无关 env 用库 readEnvLayer 解析而 shell 四键保留宿主配对/探测逻辑，docs/configuration.md 键表由 scripts/sync-settings-table.mjs 生成并有 --check 测试，settings-schema.test.ts 增加 expectTypeOf 键集合护栏。m4f-pi-libs 新增 packages/pi-settings/src/env.ts（ADR 0004，readEnvLayer/parseEnvValue，commit 07d5551）。注意 @mystery4f/pi-settings@0.1.0 仍未发布到 npm（E404），pi-pretty-task 与 pi-dual-mem 的 package-lock.json 未更新，CI npm ci 需先发布 0.1.0；本地通过 npm pack 生成的 tarball 用 --no-save --no-package-lock 安装。本地 pi-pretty-task 仓库内未跟踪的 .pi/pretty-task.json 设了 maxRunningTasks=40，使 settings.test.ts:284（默认 20）在 main 工作区失败，属于既存环境问题，干净 worktree 下通过。

*Relevance: medium*
*Context: Migrating pi-pretty-task config runtime to shared pi-settings*
*Tags: pi-pretty-task pi-settings schema config*

---
*Observed: 2027-01-02T07:51:14.066Z*
