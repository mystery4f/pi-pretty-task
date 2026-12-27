# 0051 摘要 widget 带边框，左键点击展开任务明细

## 状态

已接受（2026-12-19）

## 背景

- 面板关着时的摘要已经是编辑器上方的一行 widget（ADR-0003 的「状态行」后来落到了 `PI_PRETTY_TASK` 槽位），但它只是 `setWidget` 的纯字符串数组：没有边框，不接收鼠标，除了计数什么也看不到。
- 用户要求参考同一作者的 `pi-dual-mem` 插件：摘要栏带圆角边框，左键点击展开成明细卡片，再点收起。
- pi 的 `setWidget` 同时接受 `string[]` 与 `(tui, theme) => Component` 工厂；只有组件形态能实现 `handleMouse` 与按主题着色。

## 决策

- **摘要改为组件工厂。** `publishStatus` 调用 `ui.setWidget(SUMMARY_KEY, (tui, theme) => new SummaryWidget({...}), { placement: "aboveEditor" })`；组件在 `src/ui/summary-widget.ts`。
- **带框，但保持克制。** 上沿 `╭─ pretty-task ─…╮`，正文 `│ … │`，下沿 `╰─…╯`，边框色用 `borderAccent`（与卡片、面板同一 token），两侧各留一列边距，宽度铺满终端。终端窄到放不下框（宽度 < 6）时退回无框的纯文本行，绝不折行。折叠态正文仍是原来的 `statusLineText(tasks, hint)` 一行，文案不变。
- **左键点击切换展开。** `handleMouse` 只认左键 `click`，切换展开状态并调 `tui.requestRender()`，返回 `handled`；其他鼠标事件忽略，不让出去。展开状态放在扩展实例的闭包里（`SummaryWidgetState`），`publishStatus` 反复重画不会把它冲掉；`/pretty-task-tasks` 与快捷键仍是打开完整面板的入口，点击只切换摘要卡。
- **展开是任务明细，不替代面板。** 展开后先显示摘要行，再按 `updatedAt` 新到旧（ADR-0010）列最多 `SUMMARY_DETAIL_ROWS = 8` 条记录：`● 名称 id · 种类 状态 [exit] [徽标]` 加右侧数字，复用面板的 `kindWord` / `exitText` / `badgeWords` / `rightText` 与 `STATUS_COLOUR`，不另写一套格式；超过 8 条时末行暗色写 `… N more · /pretty-task-tasks shows all`。计数仍含子记录（ADR-0014），明细也按收到的记录列。
- **不新增设置与环境变量。** 展开状态不落盘、不跨会话；十个 `PI_PRETTY_TASK_*` 与 `pretty-task.json` 的键保持不变。
- **修订 ADR-0003 的形态描述。** 「不做常驻任务列表 widget」不变；面板关闭后的那一行摘要由无框文本升级为带框、可点击展开的组件。

## 后果

- 单元测试（`test/unit/summary-widget.test.ts`）钉框宽、窄屏退化、折叠/展开文案、明细排序与 8 条上限、点击只认左键；集成测试钉 `setWidget` 走组件工厂且点击后重画保持展开，重发摘要不丢展开状态。
- `test/support/extension-harness.ts` 的 `setWidget` 需支持工厂形态（用假 TUI 与 `plainTheme()` 渲染出文本行并保留组件引用）。
- 预览：`scripts/preview/transcript.mjs` 改为调用真实 `SummaryWidget` 组件渲染 `status:line`，重出 `docs/preview-frames.txt`、`docs/preview-status.png` 与 GIF 中对应帧；README 与 `docs/previews.md` 的描述同步改写。
