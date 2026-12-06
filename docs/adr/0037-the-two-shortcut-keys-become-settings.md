# 0037 — 两个快捷键变成配置项：pi 的 KeyId 语法、按平台取值、加载时自证

## 状态

已接受（2026-12-06）

## 背景

插件有两个键，写死在代码里：`ctrl+shift+b`（`src/index.ts` 的 `registerShortcut`，放走唯一一条在等的命令）与 `shift+down`（`src/ui/tasks-command.ts` 的 `TASKS_SHORTCUT`，打开面板）。写死的代价在用户那边先到期：herdr-app 的 `~/.config/herdr-app/keys.json` 在 `global` 段把 `ctrl-shift-b` 绑成 `layout.toggle:sidebar`，而它的分段优先级是 `terminal` > `layout:<name>` > `global`，所以这个键在 herdr-app 那层就被吃掉，pi 根本收不到。

pi 侧也没有现成的旋钮：`~/.pi/agent/keybindings.json` 只按动作名（`app.*` / `tui.*`）寻址，而扩展的快捷键是以字面 KeyId 存进 `extension.shortcuts` 的（`registerShortcut(shortcut, …)`），那份文件永远改不到这两个键。

于是「可配置」必须落在插件自己身上，并且有三个不能靠猜的问题：

- **一个字符串到底能不能当键按。** `matchesKey` 对解析不了的 KeyId 一律返回 `false`，`registerShortcut` 也只是把原字符串塞进 Map——写错一个字母，结果是安静地不响应，而不是报错。
- **键名字有几种叫法。** pi 只认 `ctrl`、`shift`、`alt`、`super`；键盘上印的是 `cmd`、`option`、`win`，用户在 macOS 与 Windows 之间同步同一份配置时最先撞上的就是这层方言。
- **同一个默认值在三个平台上是不是同一个答案。** macOS 的 Option 在非美式布局上出字符，Windows 的 `ctrl+alt` 是 AltGr，而不在 Kitty 键盘协议里的终端根本分不出字母的 Shift。

### 实测（2026-12-06，本机 Arch + herdr-app + herdr-core 终端）

探针面板里跑 `cat -v`，用 `hc keys` 送 `alt+shift+b`：

| 程序是否协商过键盘协议 | 送进去的键 | 终端写出的字节 | pi 的 `parseKey` |
|---|---|---|---|
| 没有（`cat -v`） | `alt+shift+b` | `1b 62`（`ESC` + `b`） | `alt+left`——Shift 丢了 |
| 有（探针发了 pi 自己的 `\x1b[>7u\x1b[?u\x1b[c`） | `alt+shift+b` | `1b 5b 39 38 3b 34 75`（`CSI 98;4u`） | `shift+alt+b` |
| 同上 | `alt+b` | `CSI 98;3u` | `alt+b` |
| 同上 | `ctrl+shift+b` | `CSI 98;6u` | `shift+ctrl+b` |
| 没有（传统模式） | `ctrl+shift+b` | `02` | `ctrl+b`——Shift 同样丢了 |

终端回 `CSI ? 7u` + DA `CSI ? 62;22c`，说明它接受 flags 7（disambiguate + 事件类型 + 备用键）。herdr-app 的指南也写明「Terminal keys honor the program's negotiated Kitty mode, including on Windows」，所以 Windows 的 herdr-app 走同一条编码。

结论：`alt+shift+b` 可用，条件是跑在协商过协议的终端里（pi 会协商），并且 macOS 上 `option_as_alt` 别把它关掉——它的默认值 `auto` 只在 US / US International / ABC / ABC-India 布局把 Option 当 Alt。

## 决策

### 一、两个键是 `"settings"` 的字段，不是环境变量

`pretty-task.json` 的 `"settings"` 增加两个键，走 ADR-0029 的四层读取（`env` > `project` > `agent` > `default`）；它们的路径与页面分组由 [ADR-0039](0039-settings-are-dotted-paths-grouped-and-recorded-by-press.md) 定为 `shortcuts.tasks` 与 `shortcuts.release`。**不加环境变量**：ADR-0029 已经把那十个 `PI_PRETTY_TASK_*` 冻结，为了类型整齐去造第十一个等于把冻结解冻。

因此 `SETTING_ENV_BY_KEY` 的类型从 `Record<SettingKey, string>` 改成 `Partial<Record<SettingKey, string>>`，两个新键没有条目；设置页对没有环境变量的键显示「JSON only, no PI_PRETTY_TASK_* variable」，而不是打印一个空的变量名。

层里存的是**文件原样的拼写**，`Settings.shortcuts` 存解析后的规范形式。两者刻意不同：面板显示与写回的是用户写的字，行为用的是解析结果，保存不会把一个 `alt+shift+b` 改写成 `shift+alt+b`。

### 二、语法就是 pi 的 KeyId，另加四个键盘叫法

修饰键四个：`ctrl`、`shift`、`alt`、`super`。别名只收三个来源的四个词——`option` → `alt`（macOS 键盘上的 Alt），`cmd` / `command` / `win` → `super`（macOS 的 Command、Windows 键）。这层归一化的理由不是宽容，而是同一个人的多台机器共用一份配置：macOS 上写 `option+shift+b`、Windows 上写 `win+b` 都是他们键盘上真实印着的字。

顺序不限（`alt+shift+b` 与 `shift+alt+b` 是同一个键），规范化按 `ctrl`、`shift`、`alt`、`super` 排列——`ctrl` 在前是为了让默认值 `ctrl+shift+b` 的渲染与文档写法一致。基础键按 pi 自己的语法接受：一个字母或数字，或 pi 已知的名字（`escape`、`tab`、`enter`、`home`、`end`、`pageUp`、`arrow`、`f1`–`f12`、以及符号名）。

拒绝的情况一律在**加载时**抛出，消息按 ADR-0029 的形状带键名、收到的值、可接受的东西：未知修饰键、同一修饰键写两遍、pi 解析不了的基础键。

### 三、默认值按平台取值，三个平台今天相同，理由写在这里

`defaultShortcutKeyIds(platform)` 是唯一决定默认值的地方，`linux` / `win32` / `darwin` 各有一行：

| 平台 | `shortcuts.tasks` | `shortcuts.release` | 为什么 |
|---|---|---|---|
| linux | `shift+down` | `ctrl+shift+b` | 沿用这两个键出现之前的写法，谁都不用改 |
| win32（含 WSL） | `shift+down` | `ctrl+shift+b` | 同上；herdr-app 在 Windows 上也跟随 Kitty 模式，`ctrl+shift` 分得开 |
| darwin | `shift+down` | `ctrl+shift+b` | 同上；`ctrl` 不受 `option_as_alt` 影响，而 `alt` 系列在非美式布局上会变成字符 |

三行写成三行而不是一个兜底，是为了下一次某个平台要不同答案时有一个落点，而不是在一段共享代码里加 if。

### 四、默认值带着已知代价，写进文档而不是藏起来

- `ctrl+shift+b` 会被把键绑在程序之前的终端吃掉（本机 herdr-app 的 `global` 段就是这样），
- 不在 Kitty 键盘协议里的终端把 `ctrl+shift+b` 与 `ctrl+b` 送成同一个字节（上表实测）,
- `alt+shift+b` 也不是免费：字母带 Shift 只有 CSI u 那条路分得开，macOS 的 `option_as_alt` 默认只在美式布局生效。

所以默认值不改（改默认等于替所有人换键），代价写进 `docs/configuration.md` 的「快捷键」一节，由用户决定换不换。

### 五、两个键自己比冲突，不信 pi 的检查

pi 的冲突检查是字面小写比对（`buildBuiltinKeybindings` 的 `key.toLowerCase()`），`alt+shift+b` 与 `shift+alt+b` 在它眼里是两个键，而终端送上来的是一次按键。所以 `readSettings` 解析完两个键之后按**规范形式**比一次，相等就抛错，消息里带两个键的来源层：

```
settings.shortcuts.tasks (from project) and settings.shortcuts.release (from agent) are the same key "ctrl+shift+b"; one press cannot open the panel and let a waiting command go, so one of them would never fire
```

### 六、一个值，五处表面

`Settings.shortcuts: { tasks, release }`，每项是 `{ keyId, label }`：`keyId` 交给 `registerShortcut` 与任何面向模型的文字，`label` 交给面向人的界面（`label` 按 pi 的 `formatKeyPart` 口径生成，`alt` 在 darwin 显示成 `Option`，方向键画成 `↓`）。

加载时取一次，之后不再重读：注册无法撤销，所以本实例的每一处表面都写这个值，面板里改过的值等 `/reload` 才生效（这两个键因此进了 `RELOAD_REQUIRED_SETTING_KEYS`）。喂到的地方：

- `src/index.ts` 的 `registerShortcut`（放行键）与 `src/ui/tasks-command.ts` 的 `registerShortcut`（面板门）；
- `TASKS_SHORTCUT` / `TASKS_SHORTCUT_LABEL` / `TASKS_HINT` 改成从 KeyId 生成，状态行用 `tasksHint(shortcuts)`；
- 面板底部那条提示（`foregroundHint`）读 `PanelSource.shortcuts`；
- `pretty_task_bg_run` 两段参数描述（`wait`、`waitSeconds`）与工具内那句「还有谁在等」的文字；
- 改道卡片与工具返回里的原因从句（`detachReason`、`detachedNotice`、`detachedCardRenderer`）。

## Considered Options

**改 herdr-app 的键。** 把 `ctrl-shift-b` 从 `global` 挪走，pi 的默认值立刻能按。否决：那是用户自己的窗口配置，同步到其他机器一起变，而且这次要解决的问题是「插件写死」，不是「撞了谁」。

**在 `keys.json` 的 `terminal` 段加一条透传。** 一行 `"ctrl-shift-b": "terminal"`，`global` 的侧栏绑定留着。否决：终端有焦点时这行吞掉它，而 herdr-app 里几乎总有终端有焦点，实际效果接近把侧栏键删了，只是文件里还留着一条按不到的绑定。用户自己拍板走「只改插件」。

**拒绝别名，只收 pi 的四个词。** 最省事，也最像 pi。否决：同一份配置要在 macOS 与 Windows 之间同步，`option` 与 `win` 是键盘上印着的字，让用户去翻译一遍不是配置，是考试。

**一个默认值走天下。** 省掉平台表。否决：macOS 的 Option 与 Windows 的 AltGr 都是真实差异，一个默认值等于把差异留给用户自己撞。

## 后果

- `"settings"` 从十项变十一项，`docs/configuration.md` 的计数、表格与示例跟着改；十个环境变量仍然是十个。
- 设置页多两行，`docs/preview-settings.png` 重出。
- 面板底部提示、状态行与动画里的门键写法统一成 `Shift+↓`（`label` 从 KeyId 生成，pi 的拼接用 `+`）。
- 工具文字里那两段描述改成插值后的模板字符串，默认配置下与改前逐字节相同，`test/unit/tool-text.test.ts` 的预算数字不动。
- 用户换键只需要写一处；写错了会在加载时失败，pi 打印成 `Failed to load extension: …`，`npm run load-check` 能读到同一句。

## 手动动作

用户自己那份 `~/.pi/agent/pretty-task.json` 由用户写，插件不代写：

```json
{
  "settings": {
    "shortcuts": { "release": "alt+shift+b" }
  }
}
```

`alt+shift+b` 解析成 `shift+alt+b`，`/hotkeys` 里显示 `Shift+Alt+B`。

## 修订 2026-12-06

两个键的路径、页面分组与录入方式改了，本 ADR 只保留当时的取值决定：[ADR-0039](0039-settings-are-dotted-paths-grouped-and-recorded-by-press.md) 把它们从 `"settings".tasksShortcut` / `releaseShortcut` 改为 `shortcuts.tasks` / `shortcuts.release`，旧名不再兼容（加载报错指出改哪一行），面板里改键改为「按一下就录」。KeyId 语法、别名表、按平台取默认值、解析后自比冲突这四条不变。
