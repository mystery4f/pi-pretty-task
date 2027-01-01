# 0047 — 设置页由一张 schema 表驱动：一行一项，输入即搜索
## 状态
已接受（2026-12-11）
## 背景
- 设置页的信息原来散在四处：`SETTING_SUMMARY` 写文案、`settingGroups` 写分组、`isCycleSettingKey` 写哪些键按 Enter 循环、`nextCycledSettingPatch` 再写一遍同一批键和取值。加一个键要改四处，漏一处不报错——只是那一行按 Enter 没反应，或者文案还写着旧键名。
- 面板把五列（`KEY` / `EFFECTIVE` / `SOURCE` / `TARGET FILE` / `APPLY`）塞进 100 列以内的宽度：每一列都窄到只能放缩写，`requires /reload` 被切成 `re…`。用户看过参考实现（`@vanillagreen/pi-extension-manager` 的 `/extensions:settings`）后选定了它的形态：一行一项、值紧跟名字、下方一条说明。
- 原来的按键把可打印字符当命令用：`t` 切目标、`d` 清键、`s` 返回、`1/2/3` 切任务页。板子上没有搜索，因为每个字母都已经被占掉了。
## 决策
- **一张表说完全部。** `SETTING_SPECS`（`src/ui/panel/settings-view.ts`）是唯一来源：每个键带 `label`、`summary`、`control`（`toggle` / `enum` / `number` / `text` / `shortcut`）、`values`（循环顺序）、`group`、`platform`。标签页、行、搜索、Enter 的行为、哪些值能循环，全部从它派生；`isCycleSettingKey` 只剩查 `control` 一行。环境变量名仍取自 `SETTING_ENV_BY_KEY`，那十个变量的名字由 ADR-0029 冻结。
- **输入即搜索。** 面板上任何可打印字符都进查询，不再需要先按 `/`；`Backspace` 删一个字符，`ctrl+u` 清空。过滤匹配 `key`、`label`、`summary`、`control`、允许取值和生效值，所以 `retention`、`output cap`、`cmd` 都能命中。
- **标签页取代一张长表。** 页签是 `All` + 每个分组一页 + `Templates`（source 有写入器时才出现）：`All` 页按分组画小标题，行本身仍是设置；分组页只列该组的键；`Templates` 页把模板从「设置行下面」搬成独立页。`Tab` / `Shift+Tab` 走页签，当前页签始终画在可见范围里，画不下时两侧出现 `‹` `›`。
- **样式照参考实现（`@vanillagreen/pi-extension-manager` 的 `/extensions:settings`）搬。** 页签是药丸：当前页 `accent` + `inverse` + 粗体，其余 `accent` 字压在 `selectedBg` 上；搜索是占满整行宽的 `toolPendingBg` 色带（` > query` + 光标块），不是列表里的一行；分组标题 `accent` 粗体、组间空一行；选中行整行铺 `selectedBg`，无箭头字符；模板页同形。页脚的键位提示仍是本面板统一的那一行（列表页/详情页共用），不为设置页单独换一套。
- **一行一件事。** 行 = 名称 + 生效值，没有来源列，也没有行内标记：来源用值的颜色表达——用户层写的值 `success`、默认值 `muted`、选中行 `text`、编辑中 `accent`；具体来自哪一层写在选中行的说明里。说明紧贴选中行下方（不是列表末尾），四空格缩进，依次是说明、`from <层> (<环境变量>) · applies immediately|after /reload`、四层取值、以及被 env 遮蔽的警告。数值照原样打印（`20971520`），人读的大小写进说明，不为了好看截断成看不出实际值的样子。
- **键位重排，只留不会撞搜索的那些。** `↑/↓` 走当前页的行，`PageUp/PageDown` 一次走八行，`Enter` 循环或编辑，`alt+r` 把选中项还原默认——从目标文件删掉该键，`Templates` 页删模板——且编辑到一半也能按，草稿直接丢弃，`ctrl+t` 切目标文件（`project` / `agent`），`←` / `Esc` 回列表，`alt+q` 关面板。旧的 `t`、`d`、`s`、`1/2/3`、`Space` 在设置页里全部作废——它们现在只是查询里的字符。快捷键行仍是按键录制（ADR-0039）：`Enter` 进入捕获态，下一次按键就是值，`Esc` 取消。
- **写字与生效边界不变。** 落盘仍走 `writeSettingsFile`（原子写、保留同文件 `"templates"`、写完重读校验），四层优先级、`env` 遮蔽提示、`shell` 与 `shellPath` 同层配对都照 ADR-0029。
## 后果
- 加一个设置键只改 `SETTING_SPECS` 一处；分组标题、标签页、搜索文本、循环行为跟着走，测试按 `settingSpec()` 断言而不是抄一份键表。
- 设置页从此没有「命令字符」，所以它不能再用 `s` / `t` / `d` 这类单键——这是账户上真实的代价，写在 README 的 Settings keys 一行里，也写进 ADR-0029 的修订。
- `Space` 不再切换开关（它现在是查询里的空格），`Enter` 是唯一的提交键。
- 页面结构变了，`docs/preview-frames.txt` 与截图随之重出；`npm run preview:check` 是唯一守住「README 里的图就是代码画出来的那张」的地方。


## 修订 2027-01-02

ADR-0079 取代本 ADR 的样式决策与「`SETTING_SPECS` 手写一张表」的形态：唯一来源升格为 `schema/pretty-task.schema.json`，设置页由它动态生成；`All` 页补画分组标题，选中行改为竖条 + 粗体，搜索并入页签行，说明区压缩为两行。输入即搜索、键位重排、写字与生效边界继续有效。
## 修订 2026-12-17

ADR-0050 在 `SETTING_SPECS` 中新增 `panel` 分组（页签标签 `PANEL`，排在 `SHORTCUTS` 之后）与两行：`panelHeight`（number）与 `panelPosition`（enum，`editor-slot` / `overlay`）。页签、行、搜索与还原默认继续从同一张表派生，交互键位不变；默认 20 行使 `docs/preview-frames.txt` 与截图按新布局重出。
