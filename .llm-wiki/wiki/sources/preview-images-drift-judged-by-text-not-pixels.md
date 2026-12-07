---
type: source
title: 预览图漂移要用文字层判，像素宽度会被字体度量骗
status: insight
category: testing
created: 2026-12-07
updated: 2026-12-07
slug: preview-images-drift-judged-by-text-not-pixels
---

# 预览图漂移要用文字层判，像素宽度会被字体度量骗

## 现象

`npm run preview` 渲染出的 PNG 与仓库里提交的那批不一致：宽度 1962→1922，`docs/preview.png` 体积 317 KB→277 KB。看起来像面板回归。

## 判定方法

- 先看渲染是否确定：连跑两次，`md5sum docs/preview-*.png` 相同 → 常量差异，不是抖动。
- 再用文字层对比而不是像素层：`npm run preview:dump` 打印每一帧的纯文本。取老提交建临时树（`git archive <sha> | tar -x`，`mklink /J node_modules` 复用依赖，`npm run build` 后跑 `node scripts/preview/dump.mjs`），与当前树的 dump 逐行 diff。
- 结果：只有 settings 帧不同（老树 26 行无分组标题，现在 30 行带 PROCESS / NOTIFICATIONS & RETENTION / SHELL），其余帧逐字相同。

## 两个坑

- 页面宽度是 `ch` 单位（`scripts/preview/page.mjs`: `<pre style="width:${columns}ch">`），字体回退一变，整张图就宽 40px，拿像素宽度判回归会误判。
- `import("./scripts/preview/preview.mjs")` 会把整轮渲染跑一遍（模块顶层就是 CLI 主流程），一次误 import 当场改写 12 张图。

## 结论

图变了先比 `preview:dump` 的文字；文字一致就说明是字体度量漂移，不是代码。真正的隐患是仓库里没有任何东西把「面板文字」和「提交的图片」绑在一起，图片可以静默过期（本例中从 `cdda8d1` 起就过期了）。

关联 [[concepts/推送优先的传输面]] 无关，仅作 [[syntheses/pi-pretty-task-文档索引]] 的补充记录。

*Category: testing*

---
*Captured: 2026-12-07*

## Related

_Add links to related pages._
