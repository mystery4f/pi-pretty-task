# 0078 — 预览管线改用 @mystery4f/pi-preview

## 状态

已接受（2027-01-02）

## 背景

- ADR-0076 把预览管线改成真实 pi 终端壳、DOM 实测裁切与专题 GIF 拆分，但页面模板、配色、截图/GIF 编码、帧文本 diff 与 GIF 校验仍留在本包 `scripts/preview/`。
- 这些通用能力已抽成公共包 `@mystery4f/pi-preview`（0.1.0，源码在 `mystery4f/m4f-pi-libs` 的 `packages/pi-preview`），本包不再维护第二份实现；抽取任务见 issue #111 / #119。

## 决策

- `@mystery4f/pi-preview` 以精确版本 `0.1.0` 放进 `devDependencies`；它是预览/构建工具依赖，不进插件运行时 `dependencies`。
- `scripts/preview/page.mjs`、`theme.mjs`、`shoot.mjs`、`frame-diff.mjs` 只保留薄转发：分别 re-export 包里的 `terminalPage`，`PALETTE`/`makeTheme`/`assertWidths`/`visibleWidth`，`launchBrowser`/`screenshot`/`composeFrame`/`writeGif`，`diffFrameText`/`formatFrameDiff`/`parseFrameText`。
- `scripts/preview/gif-check.mjs` 改用包里的 `readGif`/`validateGif`/`buildGifManifest`，`visual-check.mjs` 改用 `comparePngFiles`/`DEFAULT_SSIM_THRESHOLD`，`frames.mjs` 从包里取 `formatFrames`。
- 本包仍拥有 `manifest.mjs`、`render.mjs`、`pi-shell.mjs`、`fixtures.mjs`、`record.mjs`、`preview-plan.mjs` 与 `docs/preview*` 基线/布局；这些是 pi-pretty-task 的面板、场景与门禁，不属于公共工具包。
- 保留 `page.mjs` 等转发文件作为稳定入口，`preview.mjs`、`render.mjs`、`check-frames.mjs` 的导入路径不变；`docs/previews.md` 的管线说明同步改为“只转发”描述。
- `@mystery4f/pi-preview` 后续 `0.1.1` 已通过 CI OIDC 发布带 provenance；本 ADR 的依赖升级单独做。

## Considered Options

- 继续保留本地实现（弃）：页面模板、截图/GIF 编码与校验会在两个插件里漂移。
- 把整个预览管线搬进公共包（弃）：manifest、pi 终端壳与面板渲染绑定本包的 UI 和样例数据，不是通用库职责。
- 把包放进 `dependencies`（弃）：预览工具只在构建/文档管线运行，插件运行时不需要它。

## 后果

- 预览脚本仍按原路径运行，输出图片与文本帧基线不变；`npm run preview:check`、`npm run preview:visual` 与 README 覆盖测试继续守住本包场景。
- 干净安装/CI 需要安装 devDependencies 才能生成预览；外部工具复用直接依赖 `@mystery4f/pi-preview`。
- 页面、主题、截图/GIF 编码与校验的修复统一在 `m4f-pi-libs` 发布，本包只跟版本升级。
