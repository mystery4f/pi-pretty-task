# 0048 — 渲染面分两层：调用扁平行，消息带框卡

## 状态

已接受（2026-12-11）

## 背景

- 扩展的可见表面有两类：`pretty_task_*` 工具的调用行与结果行（一回合里出现十几次），与会话消息（任务完成通知、循环信号、循环唤醒、转入后台卡片——出现稀疏）。
- 早前设计把两种表面画成同一套样式，用户在图审后明确分开了它们：**通知的用边框，调用的用扁平行**（2026-12-11），并让工具调用在宿主提供的灰带里继续扁平行。
- 一个回合里工具调用往往十来次；每条都套 4–6 行的圆角框，正文会被一排排框压住，这是「通知框、调用平」的原因，不是技术限制（`renderShell: "self"` 可以让工具行也接管外壳自画框）。

## 决策

- **调用行**（`src/ui/tool-rows.ts`）：扁平行语法 `▣ <verb>  <name> · chip · chip`，第二行 `  $ <command>`（提示词 `✎`、模板 `⟳`）；结果行用 `└ ● <status>  <id>  · meta` 挂在调用下，两行缩进一档，正文超过 8 行折叠为 `… N more lines`。工具行不接管渲染外壳，保持宿主给的灰底带。
- **消息卡**（`src/ui/card.ts` + `src/ui/notification.ts`、`src/ui/loop-wake.ts`）：四张消息共用 `cardComponent`——圆角框，左上角是主题（任务的 name 或记录 id），右上角 `▣ pretty-task`，第二行是状态（`● completed`、`⚑ signalled`、`↻ loop fire`、`↪ detached`），正文缩进在框内，末行暗色 action hints（`read: pretty_task_bg_logs id=…`）。
- **模型可见文本不变**：渲染只是用户界面；`noticeText`、`signalText`、loop 的 prompt 仍以原样作为消息 content 发给模型。改画法不改变模型读到的东西。
- **颜色单表**：状态色只来自 `STATUS_COLOUR`（`src/ui/status-colour.ts` 一张表），卡片与面板、结果行不可能各用一种色。
- 卡片上沿有一条规则：窄终端先丢右上角品牌、再截断标题，绝不把标题挤成折行；卡片宽到 `MAX_CARD_WIDTH`（100）封顶，不随超宽终端无限摊开。
- 同一记录的多个通知各是各的卡（会话记录只增不改），不合并、不套娃。

## 后果

- 一回合的密集工具调用保持低视觉噪音；稀疏的通知卡承担「一眼认出是 pretty-task」的任务。
- 新增一种消息 = 复用 `cardComponent` 填一份 `CardSpec`，不再各写一套排版。
- 测试分两层：`test/unit/card.test.ts` 钉框的测量（行宽、封顶、窄屏截断），`test/unit/notification-cards.test.ts` 钉四张卡的填充；集成测试仍走真渲染器断言主题与 token。
- 既有通知测试断言过的措辞（`exit code: 0` 等）改为卡片形态（`exit 0` 进 meta），属本 ADR 的画法变更，不是文案变更。

## 未做

- 工具行不接管 `renderShell: "self"`：若将来要全部带框，只需在 `renderToolCall` 外再包一层 `Box`，本 ADR 不提前做。
- README 的 `docs/preview*.png` 已随 `npm run preview` 重渲，但其截图只覆盖 `/tasks` 面板，不覆盖消息卡；卡片的真机样貌以会话内渲染为准。