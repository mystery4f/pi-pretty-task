---
type: source
title: readSettings 不给 agentDir 时单测读的是本机配置
status: insight
category: testing
created: 2026-12-03
updated: 2026-12-03
slug: unit-tests-read-machine-agent-config
---

# readSettings 不给 agentDir 时单测读的是本机配置

## 现象

`test/unit/settings.test.ts` 里 46 个 `readSettings()` 调用中 20 个没给 `agentDir`。`readSettings` 的取值链是 `options.agentDir ?? parseAgentDir(env)`，env 里也没有 `AGENT_DIR_ENV` 时落到 `join(homedir(), ".pi", "agent")` —— 于是单元测试读的是**跑测试那台机器**的 `~/.pi/agent/pretty-task.json`。

实测代价：本机该文件里有 `foregroundTimeoutSeconds: 300`，用例断言默认值 0 却拿到 300000，CI run 158 红。

## 修法与护栏

- 测试文件里加 `readSettingsIn(options)`：内部 `readSettings({ agentDir: "/work/agent", ...options })`，显式传入的 `agentDir` 仍然优先。
- 新增一条扫描测试：遍历 `test/` 下所有 `.ts`，用括号配平找出每个 `readSettings(` 调用，参数里既没有 `agentDir`、也没有 `AGENT_DIR_ENV`、也没有 `// machine:` 标记的，报成 offender。
- 唯一豁免：断言 pi 自己默认路径的那条用例，读真实 home 目录是有意的，行尾写 `// machine:`，且只断言路径、不断言任何该文件能设的值。

## 判断要点

这不是 prettier 式的洁癖：默认值断言（0 表示关）与开发者本机配置直接冲突，一旦有人把某个键写进 agent 配置，测试就从绿变红而且看不出原因。任何读文件层的单测都要显式给目录。

相关：[[sources/obs-2026-12-03-ci-250-process-exit]]

验收：`npm run test` 695 项全过，CI run 47149311761 success。

*Category: testing*

---
*Captured: 2026-12-03*

## Related

_Add links to related pages._
