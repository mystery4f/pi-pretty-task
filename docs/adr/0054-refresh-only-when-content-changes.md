# 0054 刷新只做有变化的重绘：widget 去重与面板空闲降频

## 状态

已接受（2026-12-21）

## 背景

- 调度定时器每秒调用 `publishStatusLine()`，`publishStatus` 每次都会 `readScopeTasks`、构造视图并 `ui.setWidget(SUMMARY_KEY, …)` 新建一个 `SummaryWidget`。折叠态的行由 `statusLineText` 生成，只有运行/结束计数和快捷键提示；计数不变时，这一行与它的视图内容都不需要每秒重建。`src/index.ts` 里「倒计时是这一行的一部分」的注释与实际折叠行不一致。
- 面板 `TasksPanel` 用 `setInterval` 每秒 `refresh()` 再 `requestRender()`。只有运行中的任务（运行时长、下一次触发倒计时、跟随的输出尾部）需要每秒刷新；全部已结束时，可观察的变化只剩 `age`（ADR-0053 已改为整秒/分钟/小时），不需要每秒重绘。
- 两者的每秒重绘都会触发 pi-tui 的全屏布局/差异绘制，任务多、终端慢或面板静置时是纯开销，用户反馈可能造成卡顿。

## 决策

- **widget 按内容发布。** `SummaryWidgetState` 记住上一次发布状态（未发布 / 已清空 / 折叠行文本）：
  - 没有任务时，只在首次或上一次不是清空时调用 `ui.setWidget(SUMMARY_KEY, undefined)`；空会话不再每秒重复清槽。
  - 折叠态且 `statusLineText` 的结果与上次相同：跳过 `setWidget`，不做任何重建。
  - 展开态：每次调度轮询仍发布，因为展开明细里的运行时长、`age`、倒计时在变化；任一次发布都会更新记住的折叠行，因此折叠后若计数未变也能直接跳过下一次。
- **面板区分活动与空闲刷新。** `TasksPanel` 仍在打开期间保持同一个 1 秒定时器，但只有当前页面存在 `running` 状态的行（且不在设置页）时每秒执行 `refresh + paint`；否则每 5 秒执行一次。任务状态切换后下一次检查即自动切换节奏，不新增设置或环境变量。
- **不改调度精度。** `DEFAULT_PUMP_INTERVAL_MS` 仍是 1 秒，loop 准时触发与 `agent_settled` 的 pump 不变；只去掉重复的 widget 重建。

## 后果

- 折叠 widget 的 `setWidget` 频率从每秒降到任务计数/状态变化时；展开 widget 仍每秒刷新明细。
- 面板全部任务已结束时重新加载与重绘降到每 5 秒一次；运行中任务或跟随 tail 的详情仍每秒刷新，预览中的 `live tail refreshes every second` 不变。
- 需要补测试：折叠态重复发布只调用一次 `setWidget`、展开态仍每次发布、空会话只清槽一次；面板空闲 5 秒、活动 1 秒的节奏。预览帧与 README 无需改文案。
