# 0052 释放弹窗支持 Ctrl+V 粘贴剪贴板文本

## 状态

已接受（2026-12-21）

## 背景

- `shift+alt+b` 打开 `ctx.ui.editor` 的释放留言框；用户在其中按 Ctrl+V 没有反应，终端自己的 bracketed paste（中键或 Shift+Insert）却可以粘贴。
- 主编辑器是 `CustomEditor`，命中 `app.clipboard.pasteImage`（默认 `ctrl+v`，Windows 与 WSL 为 `alt+v` / `ctrl+v`）后读取系统剪贴板，再把文本按 bracketed paste 注入。
- `ctx.ui.editor` 打开的是 `ExtensionEditorComponent`：它只处理 `tui.select.cancel` 与 `app.editor.external`，其余按键原样交给内部的 `Editor`；`Editor` 只认 bracketed paste 序列，不认裸 Ctrl+V。
- `ExtensionUIContext` 没有暴露主编辑器的粘贴通道，也没有提供 `keyText` / `keyHint`，无法在弹窗里显示自己的提示行；`ui.pasteToEditor` 固定写入主编辑器，弹窗打开时并不指向弹窗。
- 终端把 Ctrl+V 交给应用后，弹窗收不到任何可粘贴的文本；Windows Terminal 还会把 Ctrl+V 先当作宿主菜单快捷键。

## 决策

- **弹窗打开期间临时监听原始终端输入。** `ui.editor` 调用前注册 `ui.onTerminalInput`，在 `finally` 中注销；监听器只在本次弹窗生命周期内存在。
- **把粘贴键改写成 bracketed paste。** 仅当按键匹配 `app.clipboard.pasteImage` 时，同步读取剪贴板文本，返回 `{ data: "\u001b[200~" + text + "\u001b[201~" }`，交给弹窗内 `Editor` 已有的 `handlePaste` 插入；多行文本与 `Editor` 的大段粘贴 marker 行为保持原样。
- **剪贴板读取按平台尝试命令。** Termux 用 `termux-clipboard-get`，macOS 用 `pbpaste`，Windows 用 `powershell.exe` 的 `Get-Clipboard -Raw`（显式 UTF-8 输出），Linux 依次尝试 `wl-paste` / `xclip` / `xsel`，WSL 再兜底 `powershell.exe`。命令带 1–5 秒超时与 50 MB 输出上限，任何失败都视为“没有文本”。
- **读不到文本就吞掉按键。** 剪贴板为空或命令不可用时返回 `{ consume: true }`，不把裸 Ctrl+V 继续交给 `Editor`（它本来也没有处理），也不回退到其他按键行为。
- **忽略 key release / repeat。** Kitty 协议下 release 事件也会匹配 `matchesKey`；监听器先检查 `isKeyRelease` / `isKeyRepeat`，避免一次按键粘贴两次。
- **不新增设置与环境变量，不改 `ctx.ui.editor`。** 修复只作用于释放弹窗；十个 `PI_PRETTY_TASK_*` 与 `pretty-task.json` 的键全部不动。

## 后果

- 释放弹窗里 Ctrl+V（Windows / WSL 还有 alt+v）可以直接粘贴纯文本，换行保留；大段文本按 Editor 既有规则折叠成 marker 并在提交时展开。
- 只粘贴文本，不处理图片或文件路径；release 留言本来就是纯文本。
- 监听器只覆盖一次弹窗，弹窗关闭必定注销；其他界面与主编辑器的粘贴行为不变。
- 剪贴板读取用同步子进程，按一次键会阻塞事件循环数十毫秒（Windows PowerShell 首次启动可能接近一秒）；这是无异步注入通道下的代价，超时上限保证不会卡死。
- `test/support/extension-harness.ts` 的假 `ui` 需要提供 `onTerminalInput`；纯函数 `pasteToEditorInput` 用注入的匹配函数与剪贴板读取覆盖空剪贴板、多行、release/repeat；真实平台命令靠手动验证。
