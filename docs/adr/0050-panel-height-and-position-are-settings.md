# 0050 — 面板高度与位置成为设置：高度即时重排，换位置自动重开

## 状态

已接受（2026-12-17）

## 背景

- 列表页与设置页原本是内容驱动高度，切换页面或任务增减时编辑器区域的停靠面板会跳。固定高度先定成 20 行后，用户要求把 20 作为默认值，并允许在设置页调整，保存后对当前打开的面板立即生效，不必等下次打开。
- 面板原本只走浮层（ADR-0003、ADR-0019），后来改成不传 `overlay` 的 `ctx.ui.custom`，落在编辑器槽位（editor slot）里。用户要求位置可配置：默认编辑器槽位，也可以切到居中浮层。
- 两种位置的形态由 pi 在调用 `ctx.ui.custom` 时定死：不传 `overlay` 就压进 `editorContainer`（`showTopExtensionDialog` 清空编辑器后挂载），`overlay: true` 就交给 `showOverlay` 居中合成，并只在打开那一刻解析一次 `overlayOptions`。同一个面板实例不能原地换位置。
- 按 ADR-0029 / ADR-0047，所有可调项都是 `pretty-task.json` 四层解析里的设置，由 `SETTING_SPECS` 一张表驱动，不新增环境变量（十个 `PI_PRETTY_TASK_*` 已冻结）。

## 决策

- **两个新设置键，放进新的 `panel` 分组。** `settings.panelHeight` 是数值，默认 `20`，严格范围 `10–60`；`settings.panelPosition` 是枚举，取值 `editor-slot`（默认）与 `overlay`。分组页签顺序排在 `SHORTCUTS` 之后，标签与说明都进 `SETTING_SPECS`，因此设置页的行、搜索、页签、还原默认与 `applies immediately` 提示全部从同一张表派生。两个键都没有环境变量；四层优先级、严格校验、`writeSettingsFile` 原子写和「还原默认即从目标文件删键」照 ADR-0029。
- **高度在渲染时读当前设置。** 列表页与设置页的固定高度取 `min(panelHeight, max(1, terminalRows - 2 * PANEL_MARGIN))`，终端再矮也由面板自己裁剪并保留边框和页脚；详情页与 Iteration 页仍按原有 `panelHeightBudget` 预算，不套固定高度。保存或还原 `panelHeight` 后，当前打开的面板立即按新行数重排（列表页、设置页共用这一高度），不关面板、不需要 `/reload`。
- **换位置靠关掉当前面板并按新位置重开。** `panelPosition` 变化（保存或还原默认）后，先落盘，再由面板请求关闭；`/tasks` 的打开流程循环检查新值，重新调用一次 `ctx.ui.custom`：`editor-slot` 不传位置选项，`overlay` 传 `overlay: true` 与由面板常量算出的 `overlayOptions`（宽度 90%、留边距，容器高度不再比面板自算的高度更早裁剪）。重开时仍停在设置页，保留当前目标文件（`project` / `agent`）、页签、搜索文本与选中项，用户看到的是同一页在新位置立即出现。`panelHeight` 变化不触发重开。
- **浮层里的高度同样即时。** 浮层打开期间改高度，面板自己按新行数重排；给 pi 的 `overlayOptions` 只限制宽度和留边，`maxHeight` 不锁死在打开时的那个比例，否则调高会被外层提前裁掉。
- **必要时修订旧 ADR。** ADR-0003 的「不做常驻 widget」不变，固定「浮层」的位置选择由本 ADR 取代（默认改为编辑器槽位，浮层可选）；ADR-0019 的按 pane 自算预算与窄屏规则不变，仅固定高度页改用设置值；ADR-0029 设置清单与即时生效边界、ADR-0047 的分组页签记录随之修订。

## 后果

- 改位置时面板会短暂关闭再出现，这是 pi 的槽位在打开时定死带来的可见代价；换位置后仍回到设置页，不需要重新导航。
- 高度是用户设置，不再是编译期常量 `PANEL_HEIGHT_ROWS`；预览与截图按默认 20 行重出，`npm run preview:check` 守住图像与代码一致。测试要覆盖默认值、范围与枚举校验、四层写入与还原、当前面板即时重排、换位置重开且保留设置页状态，以及 `overlay: true` 仅在 `panelPosition: "overlay"` 时出现。
- 设置页多一个 `PANEL` 页签与两行设置，搜索能命中 `panelHeight`、`panelPosition`、`height`、`position`；README 的设置表与 `docs/configuration.md` 要同步列出两个键。
