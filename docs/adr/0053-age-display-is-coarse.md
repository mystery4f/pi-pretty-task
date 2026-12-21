# 0053 任务 age 改用整秒/分钟/小时

## 状态

已接受（2026-12-21）

## 背景

- 面板每秒重绘（`src/ui/panel/tasks-panel.ts` 的 `REFRESH_MS = 1000`），摘要 widget 也在每秒一次的调度轮询里重发（`src/index.ts` 的 `DEFAULT_PUMP_INTERVAL_MS = 1_000` 经 `publishStatus` 的 `ui.setWidget` 重建）。
- 行右侧和详情页的「多久以前更新」（`… ago`）此前复用 `formatDuration`：一分钟以内带一位小数（`12.3s`），一分钟到一小时带秒（`2m 05s`）；任务结束后 age 继续每秒跳字，视觉上一直闪。
- `formatDuration` 还负责运行时长、`next` 倒计时、工具输出与通知的时间，这些需要保留现有精度（短任务能看清 `0.4s`，倒计时每秒变化本来就是信息）。

## 决策

- **新增粗粒度 age 格式化。** `src/tasks/base/format.ts` 的 `formatAge(milliseconds)` 向下取整：不满 1 分钟写整秒（`12s`），不满 1 小时写整分钟（`3m`），再往上写整小时（`1h`）；调用处自己拼 ` ago`。
- **只替换 age 调用点。** `src/ui/panel/kinds.ts`（其它会话行）、`src/ui/panel/kinds/process.ts`、`src/ui/panel/kinds/loop.ts`、`src/ui/panel/kinds/chain.ts` 的行右侧，以及 `src/ui/panel/render-parts.ts` 的 `updatedText` 改用 `formatAge`；`formatDuration` 与 `elapsedMs`、`next` 倒计时、通知和工具输出都不变。
- **widget 行为不动。** 显示条件、点击展开、明细范围和提示都不在本 ADR 内；明细行随 `rightText` 一并换成粗粒度 age。
- **不新增设置或环境变量。** 十个 `PI_PRETTY_TASK_*` 与 `pretty-task.json` 的键全部不动。

## 后果

- 不满一分钟的 age 仍然每秒变一次，但不再出现十分位；一分钟后每分钟、一小时后每小时才变，面板和摘要 widget 不再持续闪数字。
- 预览帧表和 `docs/preview*.png` 里所有 `ago` 文案需要按新格式重出。
- 测试更新：`formatAge` 边界与新文案，面板行与详情断言由 `12.0s ago` 改为 `12s ago`。
