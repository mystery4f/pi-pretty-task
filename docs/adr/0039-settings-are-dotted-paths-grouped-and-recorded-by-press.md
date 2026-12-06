# 0039 — 设置键是点分路径、页面分组、快捷键靠按键录制

## 状态

已接受（2026-12-06）

## 背景

1.9.0 把两个快捷键做成了 `"settings"` 的扁平字段 `tasksShortcut` / `releaseShortcut`（ADR-0037），面板里还是手打文本。用了几次，三件事不够：

- **名字**。`tasksShortcut` 与其它十个键平铺在同一张表里，看不出它属于「快捷键」；写进文件也是同一个样子。想要的是 `shortcuts.tasks` 这种带前缀的点分路径，面板、保存提示、报错、README 和文件都同一个写法。
- **改键**。编辑框要人自己敲 `alt+shift+b`，敲错一个字母，加载时才知道；而这台机器上真正要按的键，用户不一定写得对（Shift 在非 Kitty 终端根本送不出来，见 ADR-0037 的实测表）。
- **平铺**。设置页是十行一张表，光标是扁平的 `settingsIndex`，十行里三行是 shell、两行是快捷键，读的时候得自己分组。

不改默认值，不加新设置项。

## 决策

### 一、键就是点分路径，旧名不兼容

`SettingKey` 从 `keyof SettingsFileLayer` 改成点分字符串：

```ts
export type SettingKey =
  | Exclude<keyof SettingsFileLayer, "shortcuts">
  | "shortcuts.tasks"
  | "shortcuts.release";
```

`SettingsFileLayer.shortcuts?: ShortcutsLayer` 是嵌套对象，`layerValue(layer, key)` 读叶子，`assignSettingValue(target, key, value)` 写叶子（`undefined` 删叶子、保留兄弟）。文件因此写成：

```json
{ "settings": { "shortcuts": { "tasks": "shift+down", "release": "alt+shift+b" } } }
```

旧的两个扁平名**不做兼容**：它们不被读取，两套名字并存等于给「一个键一个名字」破口子，而且永久；加载时自动改写用户的文件更不该由加载路径做。取而代之的是一句能照着改的警告（ADR-0029 修订 2026-12-07 之后未知键不再致命，这句走警告通道，显示在 `/tasks` 设置页顶部）：

```
…/pretty-task.json: settings.tasksShortcut was ignored; it was renamed to settings.shortcuts.tasks, move the value there
```

`RENAMED_SETTING_KEYS` 只用于这句文本，不参与读取。

### 二、分组是渲染，光标仍只走键

`settingGroups(platform)` 是分组的唯一来源，`settingKeysForPlatform` 是它展平的结果，所以**列表顺序与光标顺序是同一份数据**：

| 组标题 | 键 |
|---|---|
| `PROCESS` | `outputCapBytes`、`maxRunningTasks`、`adoptForeground`、`foregroundTimeoutSeconds` |
| `NOTIFICATIONS & RETENTION` | `notify`、`retentionDays` |
| `SHELL` | `shell` + `shellPath`（win32）或 `posixShell` + `posixShellPath` |
| `SHORTCUTS` | `shortcuts.tasks`、`shortcuts.release` |

标题只是多打一行 dim 文本，不进索引空间；`settingsIndex` 仍然是「第几个键」，`onTemplateList()` 仍然是「越过最后一个键」。行在 KEY 列内缩进两格，四列宽度（26 / 22 / 10 / 18）不变，所以 VALUE、SOURCE、FILE 三列照旧对齐——TEMPLATES 块早就是这么画的，这里沿用同一个先例。

### 三、快捷键靠按键录制

快捷键那一行按 Enter 不再打开文本框，而是进入捕获态：下一次按键的原始序列交给 pi-tui 的 `parseKey`，解析结果再交给 `parseShortcutKey` 规范化（`ctrl`、`shift`、`alt`、`super` 的顺序，别名统一），存进草稿。

三种拒绝，都留在捕获态不丢输入：

- `parseKey` 返回 `undefined`：这段序列 pi 读不出来；
- 与另一个快捷键解析成同一个按法：一次按键不能既开面板又放走命令（ADR-0037 §5）；
- `parseShortcutKey` 不认的值（语法层面的兜底，正常按键走不到）。

Enter 保存，Esc 放弃。

**Esc 在捕获态就是取消**：它不当作「把 escape 绑上去」，因为 Esc 到处是取消键，一次误按不该改掉配置。代价写在这里：`escape` 与 `alt+q` 不能在面板里录，仍可手写进文件。

终端没有协商 Kitty 键盘协议时，`alt+shift+b` 会以 `alt+b` 送来（ADR-0037 的实测表），录下来的就是一个错的键。所以捕获成功但 `isKittyProtocolActive()` 为假时，页面提示一句「这个终端不上报全部修饰键，`/reload` 后用 `/hotkeys` 复核」。

### 四、写入只动叶子

`writeSettingsFile` 的补丁键是点分路径：写 `shortcuts.tasks` 只替换 `settings.shortcuts.tasks`，`settings.shortcuts.release` 原样留着；清除时删掉叶子，`"shortcuts"` 空了才整块删。保存提示因此读作 `Saved settings.shortcuts.tasks = … to agent (…)`，与文件里的路径一字不差。

## Considered Options

**旧名当别名读，写只写新名。** 升级无痛。否决：两套拼写要永远同步，文档得一直提一句；而这次的改名正是为了让文件里只有一个名字。

**加载时自动迁移旧文件。** 用户不用动手。否决：加载路径去写用户的文件，出错时的第一反应是「谁改了我的配置」，而这次的迁移只有一行。

**内部继续叫 `tasksShortcut`，只在文件与界面用点分。** 改动最小（约 15 处 `layer[key]` 不用动）。否决：那样代码与文件两套名字，读代码的人得先翻译一次；而一旦有人只改了一边，错的地方是静默的。

**捕获后要按两次键（一次预览一次确认）。** 更能防误按。否决：一个键按一次就该有一个键的结果，同意对照的是「Enter 保存」这一步。

## 后果

- `"settings"` 的合法叶子数仍是 12（十个扁平 + 两个点分），平台可见行数仍是 10，页面多了 4 行组标题。
- 旧文件（含本次发布前写下的）在改名之前会让整个扩展加载失败，报错点名要改的那一行；`npm run load-check` 打印同一句。
- 面板 KEY 列直接显示 `shortcuts.tasks` / `shortcuts.release`；`docs/preview-settings.png` 重出。
- 工具文字未变：快捷键仍只出现在改道卡片与参数描述里，读的是 `Settings.shortcuts`，与键名无关。
- 设置页的按键说明多一套：捕获态是 `press a key · Enter save · Esc cancel`。

## 手动动作

用户自己那份 `~/.pi/agent/pretty-task.json` 从

```json
{ "settings": { "releaseShortcut": "alt+shift+b" } }
```

改成

```json
{ "settings": { "shortcuts": { "release": "alt+shift+b" } } }
```

不改就加载失败，报错会指出这一行。
