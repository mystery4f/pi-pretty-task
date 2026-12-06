---
type: source
title: 按键分支放错位置：测试全绿、实际不生效
status: insight
category: bugfix
created: 2026-12-06
updated: 2026-12-06
slug: panel-input-branch-nested-passes-tests-live-dead
---

# 按键分支放错位置：测试全绿、实际不生效

现象：`/tasks` 设置页的快捷键行按 Enter 没反应，按键不录制。代码写好了，`npm run check/lint/test` 全绿（724 例），CI 双平台也绿，但用户一按就是旧行为。

原因：捕获分支被插在 `handleSettingsInput` 的 `matchesKey(data, "enter")` 块里面（`src/ui/panel/input.ts`），于是只有按 Enter 才会走到它，其它按键落进文本草稿分支。单元测试直接调用 `panel.captureShortcutKey(...)`，绕过了按键分发，所以从没覆盖这条路由。

修法与教训：分支要放在 Enter 处理之后、文本分支之前；测试必须从 `panel.handleInput(原始序列)` 进，例如 Kitty 的 `CSI 98;4u`，让真实路由跑一遍。`test/unit/settings-groups-and-capture.test.ts` 现在就是这么测的。

推广：任何「面板上新加一个按键分支」的改动，测试都要打在最外层的输入分发上；只测处理函数等于没测。


*Category: bugfix*

---
*Captured: 2026-12-06*

## Related

_Add links to related pages._
