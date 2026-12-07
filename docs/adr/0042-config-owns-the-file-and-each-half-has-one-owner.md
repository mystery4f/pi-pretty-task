# 0042 — 配置归 `config`：文件只有一个写者，进程的东西回到进程模块

## 状态

已接受（2026-12-07）

## 背景

- `src/tasks/base/settings.ts` 1210 行、39 个 export，一个文件三顶帽子：四层解析（`env` > `project` > `agent` > `default`）、面板词表（分组、来源、按键捕获）、模板写入。
- 它从 `base` 反向 import 了三个 `process` 模块（`limits.js`、`shell.js`、`templates.js`）：`base` 是所有人依赖的底层，却依赖了一个 kind。
- `pretty-task.json` 有两个解析器（`parseSettingsObject` 与 `process/templates.ts` 的 `parseTemplateConfig`）和两个写者（`writeSettingsFile` 与 `writeTemplateFile`），两个写者各自读整个文件、改半区、整体写回。
- 最近一个设置功能（`cdda8d1`，点分路径）改了 9 个源文件：新增一个设置项的落点不固定。

## 决策

### 一、层序写死

`entry → ui → config → tasks → base`。`config` 可以 import `tasks/process`（向下，它要用 shell 与 templates 的词汇）；`tasks/*` 不 import `config`（本 PR 后运行时一条也没有，只剩类型边）；`base` 不 import 任何上层，也不再 import `process`。

### 二、文件只有一个写者

- `"settings"` 半区归 `src/config/settings.ts`：四层解析、键表、来源、校验、读写。
- `"templates"` 半区整体归 `src/tasks/process/templates.ts`：`parseTemplateConfig` 与 `writeTemplateFile` 同一模块，一个解析者、一个写者。`writeTemplateFile` 因此不再收 `platform`/`probe`：它不校验 `"settings"` 半区。
- 两半共用的文档层下沉到 `src/tasks/base/config-document.ts`：读文件、顶层键检查（只允许 `settings` 与 `templates`）、替换一节、原子写。两个半区的所有者都依赖它，而谁也不能 import 对方，所以它必须在两者之下。

### 三、面板词表回面板

`SettingGroup`、`settingGroups`、`settingKeysForPlatform` 搬到 `src/ui/panel/settings-view.ts`：分组标题与顺序是页面的词，不是文件格式。`isShortcutSettingKey` 留在 `config`，它描述的是点分键在文件里的嵌套。

### 四、进程上限常量回进程

`DEFAULT_OUTPUT_CAP_BYTES`、`OUTPUT_CAP_ENV`、`DEFAULT_MAX_RUNNING_TASKS`、`MAX_RUNNING_TASKS_ENV` 定义在 `src/tasks/process/limits.ts`（env 名与默认值本来就是进程的概念），`config/settings.ts` 再导出它们，保持 `readSettings` 一个入口。

## 后果

- `base` 回到最底层：`src/tasks/base/` 内不再有指向 `process/` 的 import。
- 新增一个设置项只有一个落点：`config/settings.ts` 的键表加解码；面板分组若要显示它，在 `settings-view.ts` 加一行。
- 面板词表可单独测试：分组与顺序不再需要构造一个 `Settings`。
- 十只 `PI_PRETTY_TASK_*` 环境变量与四层合并语义不变，`Settings` 形状不变，读入口仍是 `readSettings`。

## 未做

- 面板的按键捕获仍在 `input.ts`：它不读文件，不属于这一刀。
- `settingKeysForPlatform` 仍以参数拿平台，未抽成注入；平台差异是一行三元表达式，抽出来反而多一层。
- `src/tasks/base/task-store.ts` 仍 import `src/tasks/kinds.ts` 的记录表——这是 ADR-0041 定下的唯一装配点，不在本次范围内。
