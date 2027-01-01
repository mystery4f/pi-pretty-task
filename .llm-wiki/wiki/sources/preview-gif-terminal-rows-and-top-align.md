---
type: source
title: 预览 GIF 的终端行数、各帧对齐与截断提示
status: insight
category: frontend
created: 2027-01-01
updated: 2027-01-01
slug: preview-gif-terminal-rows-and-top-align
---

# 预览 GIF 的终端行数、各帧对齐与截断提示

预览 GIF 的终端正文高度不是“够看就行”：在 `scripts/preview/render.mjs` 用 20 行驱动时，详情页的字段区只露出 3 行输出尾并打印 “… 13 more fields — a taller pane shows them”，反而多出一条截断提示；改回 `TERM_ROWS=26` 后详情尾完整且没有提示，成片主图 19.3s/13 帧、专题图 13.8s/13.7s。另：各帧动态裁切后高度不同，生成 GIF 必须按该张最大帧高度建立画布并把内容**顶端对齐**（`composeFrame` 的 `y0 = padding`），底端留背景色；居中会让短帧上下同时出现大黑边。实现与门禁见 `docs/adr/0076-preview-pipeline-pi-shell-and-topic-gifs.md`，`npm run preview:check` 同时校验帧文本快照和 GIF 字节/时长/画布。

*Category: frontend*

---
*Captured: 2027-01-01*

## Related

_Add links to related pages._
