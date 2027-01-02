# 0080 — 配置运行态改用 @mystery4f/pi-settings，分组元数据并入 schema

## 状态

已接受（2027-01-02）

## 背景

- ADR-0079 把键清单、校验与设置页收敛到 `src/config/pretty-task.schema.json`，但 `src/config/settings-schema.ts` 里仍手写了一份 schema 遍历：自己声明 `RawSettingSchema` / `SettingLeaf`、自己递归 `properties`、自己用 typebox `Compile` 编译校验。同一套「读 JSON Schema 段落、摊平成叶子、做枚举/范围校验、按平台过滤」的通用逻辑，在别的 pi 插件里还要再抄一遍（老板判「每个插件自己写一遍太 sb 了」）。
- 分组顺序、分组标题与页签标签（`GROUP_ORDER` / `GROUP_TITLES` / `GROUP_TAB_LABELS`）仍手写在设置页 `settings-view.ts` 里，schema 只给了叶子的 `x-group`。加一个分组或改分组顺序要同时改 schema 和 UI 两处，和「一份 schema 说完全部」矛盾（[ADR-0079](0079-configuration-is-one-json-schema-and-the-settings-page-is-generated.md) 那句「分组顺序、页签标签仍由分组元数据给出」已经被本 ADR 取代）。
- `docs/configuration.md` 里关于键数量、分组名、默认值的描述是手写的第二份，schema 一改就漂移，没有护栏。

## 决策

- **schema 根上加 `x-groups`**：`src/config/pretty-task.schema.json` 的 `properties.settings` 增加 `x-groups` 数组，每项 `{ id, title, tab }`，顺序即分组顺序，`title` 是页面里的分组标题，`tab` 是页签短标签。条目顺序固定为 `process`、`notify`、`shell`、`shortcuts`、`wakebus`、`panel`，与改动前 UI 显示一致。
- **通用 schema 读取与校验交给 `@mystery4f/pi-settings`**：新增依赖 `@mystery4f/pi-settings@0.1.0`。`settings-schema.ts` 只调 `readSettingsSchema(sectionRoot, { controls: ["shortcut"] })` 得到 `groups` / `entries` / `leaves` / `leaf(key)`，导出 `SETTING_SCHEMA`、`SETTING_GROUPS`、`SETTING_LEAVES`；单键校验委托 `validateSettingValue`，不再从 typebox `Compile` 引校验器（typebox 仍是 peer 依赖，工具参数还在用）。环境变量层对六个平台无关叶子改用 `readEnvLayer` 解析，错误文案仍由 schema 的 `x-error` 与枚举值生成，与改动前逐字一致；`parseOutputCapBytes` 保留原有导出与行为，内部委托 `parseEnvValue`。
- **默认值全部从 schema 派生**：`defaultSettingsLayer(platform)` 遍历 `SETTING_LEAVES`，按 `leafAppliesToPlatform` 过滤平台后把 `leaf.default` 写进默认层（快捷键没有 schema 默认，仍由 `defaultShortcutKeyIds(platform)` 给平台默认）；`DEFAULT_RETENTION_DAYS`、`DEFAULT_FOREGROUND_TIMEOUT_SECONDS`、`DEFAULT_PANEL_HEIGHT_ROWS`、`DEFAULT_PANEL_POSITION`、`PANEL_POSITIONS`、`MIN_PANEL_HEIGHT_ROWS`、`MAX_PANEL_HEIGHT_ROWS`、`MAX_FOREGROUND_TIMEOUT_SECONDS`、`DEFAULT_OUTPUT_CAP_BYTES`、`DEFAULT_MAX_RUNNING_TASKS` 都是 schema 默认值/边界/枚举的只读视图，不再手写第二份数字。
- **设置页分组只读 `SETTING_GROUPS`**：`settings-view.ts` 删掉 `GROUP_ORDER` / `GROUP_TITLES` / `GROUP_TAB_LABELS`，`settingGroups(platform)` 直接按 schema 分组顺序拼出标题、页签和该平台的键，空分组过滤掉；页面输出不变。
- **本包保留业务规则**：四层优先级合并（`env` > `project` > `agent` > `default`）、当前平台 `(*Shell, *ShellPath)` 的原子配对与探测、外来平台 shell 键的拒绝文案、快捷键 KeyId 解析与同键冲突检查、未知键的警告与改名提示、模板文件读写，仍是本包自己的代码，不下沉给 lib。
- **键表由 schema 生成**：新增 `scripts/sync-settings-table.mjs`（`npm run sync-settings-table`），读 `pretty-task.schema.json` 重写 `docs/configuration.md` 中 `<!-- settings-table:start -->` / `<!-- settings-table:end -->` 之间的表（键、分组、环境变量、平台、取值、默认、改后）；`--check` 模式只比较，不一致退出 1，一致退出 0。`docs/configuration.md` 里原来手写的键数/分组描述改为指向 schema 与本 ADR。
- **漂移护栏**：`test/unit/settings-schema.test.ts` 增加三类断言——`SETTING_GROUPS` 与 `settingGroups(platform)` 的顺序/标题/页签一致；默认层与 `readSettings` 的默认值等于各适用叶子的 schema `default`；spawn `node scripts/sync-settings-table.mjs --check` 必须退出 0；schema 摊平后的键集合与 `SettingKey` / `SettingsFileLayer` 键集合对齐（类型层优先 `expectTypeOf`，推导不出时退化为运行时键集合比较并留注释）。

## 后果

- 加一个设置键仍只改 schema；加一个分组也只改 schema 的 `x-groups`。分组顺序、标题、页签与页面渲染只有 schema 一个来源，`settings-view.ts` 不再持有元数据。
- 通用 schema 读取、校验与环境变量解析的维护归 `@mystery4f/pi-settings`，本包随其版本升级；本包的快路径发行入口（`letOneGo` 等）与工具文本不受影响。
- `docs/configuration.md` 键表成为生成物：改 schema 的键、分组、默认、边界或 `x-env`/`x-reload` 后必须跑 `npm run sync-settings-table`，否则单元测试失败。README 仍只说设置页由 JSON Schema 生成，保持简短。
- `package.json` 新增一条运行依赖，`dist/` 打包时把 `@mystery4f/pi-settings` 作为外部包引用；发布流程与版本号规则不变。
- 已实现并验证：`npm run check`、`npm run lint`、`npm run test:unit`、`npm run preview:check` 均通过，设置页画面与 `docs/preview-frames.txt` 无变化。
