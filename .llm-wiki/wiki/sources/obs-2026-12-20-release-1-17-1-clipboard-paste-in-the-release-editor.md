---
type: source
title: "Observation: Release 1.17.1: clipboard paste in the release editor"
tags:
  - release
  - editor
  - clipboard
  - paste
  - ADR-0052
  - pi-tui
status: observation
created: 2026-12-20
updated: 2026-12-20
slug: obs-2026-12-20-release-1-17-1-clipboard-paste-in-the-release-editor
relevance: high
observed_at: 2026-12-20T16:39:16.993Z
source_context: Fixing clipboard paste in the release dialog and releasing 1.17.1
---

# ⭐ Observation: Release 1.17.1: clipboard paste in the release editor

修复 `settings.shortcuts.release` 打开的编辑器无法粘贴剪贴板文本的问题并发布 1.17.1。根因：`ctx.ui.editor` 的 `ExtensionEditorComponent` 只处理 `tui.select.cancel` 与 `app.editor.external`，内部普通 `Editor` 只接受 bracketed paste；`ExtensionUIContext` 未暴露主编辑器的 `app.clipboard.pasteImage` 通道。实现位于 `src/ui/editor-paste.ts`：弹窗生命周期内用 `ui.onTerminalInput` 监听，匹配 `app.clipboard.pasteImage`（用户绑定优先，空则 ctrl+v）后同步读剪贴板（wl-paste/xclip/xsel/pbpaste/PowerShell），返回 `\u001b[200~<text>\u001b[201~`；release 快捷键改为 `editor: () => openEditorWithClipboardPaste(ui, RELEASE_MESSAGE_TITLE)`。ADR-0052 记录决策。测试：unit 增 `test/unit/editor-paste.test.ts`（6 例）；本机用 `script` 起真实 pi TUI，F5 临时快捷键打开弹窗后 Ctrl+V 粘贴 `clip-test\n第二行`、Enter 提交，结果文件收到同样文本。`npm run verify` 全绿（83 files / 929 tests）。release 1.17.1 已发布，publish workflow 成功，npm 与 GitHub Release 均为 1.17.1。提交 `e442ba3`（fix）与 `f03f49b`（chore: release）。

*Relevance: high*
*Context: Fixing clipboard paste in the release dialog and releasing 1.17.1*
*Tags: release editor clipboard paste ADR-0052 pi-tui*

---
*Observed: 2026-12-20T16:39:16.993Z*
