# 0055 浅色主题可读性：按底色选文字 token，结构线用 border

## 状态

已接受（2026-12-25）

## 背景

- pi 内置浅色主题 `light.json` 的白底是 `#ffffff`，`dim` 在白底上约 3.25:1，在选中行 `selectedBg`（`#dfe7ec`）和卡片 `customMessageBg`（`#e6e4ee`）上只有约 2.6:1。
- `muted` 对白底约 5.0:1，但宿主染色底比白底深，同一批底色把 `muted` 压到约 3.9–4.0:1（`selectedBg` 3.99、`customMessageBg` 3.98、工具行底色 `toolPendingBg` / `toolSuccessBg` / `toolErrorBg` 3.90–4.01）。
- 面板页框的标题带本身铺 `selectedBg` 却用 `accent` 写字（浅色下 4.38:1），详情页两行标题都是紫字，糊成一片。
- 通知卡片的标题写在卡片顶边里、跟随边框色 `borderAccent`（浅色下对 `customMessageBg` 仅 3.12:1），任务名和装饰虚线分不清主次。
- `borderMuted` 在白底上约 2.59:1，用作面板标题和标签栏分隔线太淡；`border` 约 3.67:1。

## 决策

- **文字 token 按它落在上面的底色选，不按表面名字选。**
  - 落在终端默认背景上的次要文字用 `muted`（浅色下约 5.0:1）：面板非选中行、详情页字段标签、页脚、widget 折叠与明细行。
  - 落在宿主染色底上的文字不用 `muted`，改用 `text`（浅色下对 `selectedBg` 8.50、对 `customMessageBg` 8.46、对工具行底色 8.41–8.54；深色下同样高于 4.5）：
    - 通知卡片：正文输出、截断提示、detach 说明、`status.id`、`status.meta`、底部 `hints`（`card.ts`、`notification.ts`）。
    - 工具调用与结果行（宿主包在工具行底色里）：`chips`、命令行 `body`、结果 `id` / `meta` / 正文行，以及 `parts.colour` 为 `muted` 的中性标签（`tool-rows.ts`）。
  - 面板 `listRow` 选中行遵循设置页已选行已有的 `selected ? "text" : "muted"` 规则：选中行上的次级单元格（`id`、`tag`、分隔符、`kind`、`note`、`exit`、右侧数字列、chain 步骤列的等待色与箭头）在选中时画成 `text`，非选中时仍是 `muted`；状态色和搜索命中高亮不改。
- **标题与标签带保持底色但用深字。**
  - `src/ui/panel/frame.ts` 的标题带保留 `selectedBg` 底，文字从 `accent` 改为 `text`。
  - 列表页激活标签（`tabBand`）整格文字（含 live 数）用 `text` 配 `selectedBg` 底；非激活标签保持 `muted`（`live > 0` 的计数仍是 `accent`）。
  - 设置页 `tabPill` 的非激活项去掉 `selectedBg` 底药丸，改为默认底上的 `muted` 文字（与列表页标签栏一致）；激活项保持 `accent` + `inverse` + `bold`。
  - 卡片顶边的任务标题（`card.ts` 的 `topEdge`）用 `theme.bold(theme.fg("text", ...))` 画，边框、虚线与右侧品牌仍用 `borderAccent`；状态行 `status.label` 加粗并保留原状态色，让染色底上的状态标签更醒目。
- **面板结构线用 `border`，完成态圆点用 `success`。** 承载信息的 `dim` 全部退场（改 `muted` 或按上面规则改 `text`）；`src/ui/panel/list.ts` 的标题横线、标签栏分隔符由 `borderMuted` 改为 `border`；`dotColour` 不再把 `completed` 特判为 `dim`。
- **不改主题与设置。** 不修改 pi 主题文件，不新增设置项或环境变量；所有颜色继续通过 `theme.fg` / `theme.bg` / `theme.bold` / `theme.inverse` 组合 token，不写死十六进制色值。

## 后果

- 浅色主题下落在默认底或染色底上的 `muted` / `text` 正文与次级文字对比度均不低于 4.5:1；语义状态色保留原 token（在染色底上约 3.9–4.4:1），装饰性边框约 3.1–3.9:1（满足非文字 3:1）。选中行与非选中行的次级文字明暗一致，只靠 `selectedBg` 底色块和 `›` 指针区分选中。
- 深色主题下卡片正文、工具行正文和详情标题带从 `muted` / `accent` 变为 `text`，在深色染色底上同样保持高对比；语义状态色（`error` / `warning` / `success` / `accent`）全部保留。
- 预览的纯文本帧表不记录颜色，无需重出；颜色正确性由浅色与深色真实主题渲染审计核对。
