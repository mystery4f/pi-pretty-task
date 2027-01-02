# 0079 — 配置只有一份 JSON Schema，设置页由它生成

## 状态

已接受（2027-01-02）

> 修订（2027-01-02）：「分组顺序、页签标签仍由分组元数据给出」一句被 [ADR-0080](0080-config-runtime-uses-pi-settings.md) 取代：分组顺序、标题与页签标签并入 schema 的 `x-groups`，运行态描述、校验与环境变量解析改用 `@mystery4f/pi-settings`。

老板原话：「定义一个 json schema，然后 pretty-task.json 这个配置文件一定要引用这个。然后我们的 tui 内容要基于 json schema 这个 json 文件动态生成」；页面选「分组+竖条选中」草图。

## 背景

- ADR-0047 把设置页收敛到 `SETTING_SPECS` 一张表，但那是手写 TypeScript：同一个键在 `SettingsFileLayer`、`KNOWN_SETTING_KEYS`、`SETTING_ENV_BY_KEY`、`RELOAD_REQUIRED_SETTING_KEYS`、逐键 `if` 校验和 `SETTING_SPECS` 里各写一遍，加一个键仍要改多处，所谓 schema 只是注释里的叫法。老板判「手写太 sb 了」。
- 设置页实测比 ADR-0047 的描述更糟：`renderSettingsView` 从未画分组标题（`GROUP_TITLES` 定义了没人用），`All` 页是平铺；选中行整行 `selectedBg` 色块；搜索空着也占一整行灰带；说明区第一行重复 label。老板判「丑的作呕」。

## 决策

- **唯一来源是一份真正的 JSON Schema 文件**：`src/config/pretty-task.schema.json`（draft 2020-12；落 `src/` 是因为 tsconfig `rootDir=src` 且 npm 本来就发布整个 `src/`，不另建顶层 `schema/` 目录），每个设置叶子带 `x-label`、`x-summary`、`x-group`、`x-control`、`x-env`、`x-reload`、`x-platform` 注解与 `default`、数值上下限、枚举。`KNOWN_SETTING_KEYS`、`SETTING_ENV_BY_KEY`、`RELOAD_REQUIRED_SETTING_KEYS`、`SettingsFileLayer` 的键集合、配置文件校验、`SETTING_SPECS` 全部由它派生；加一个键只改 schema 一处。运行态 `Settings`（含解析后的快捷键）仍是手写类型。
- **`pretty-task.json` 必须引用它。** 扩展写出的文件第一个键恒为 `"$schema": "https://raw.githubusercontent.com/mystery4f/pi-pretty-task/main/src/config/pretty-task.schema.json"`（JSON Schema 直接取仓库里的那份文件，不再依赖 npm/unpkg）；读取时缺失 `$schema` 静默不警告（老板 2027-01-02 明令去掉该警告），下一次由扩展发起的保存自动补上。旧扁平键名的拒绝策略（ADR-0039）不变。
- **校验用 typebox 的 `Compile`**（`typebox/compile`，已是 peer 依赖，实测可编译带 `x-` 注解的 schema），编译一次缓存；报错沿用现有逐键文案，由 schema 约束映射生成，不新增 ajv 类依赖。
- **设置页动态生成**：`SETTING_SPECS` 改为从 schema JSON 派生的常量，UI 不再持有任何键清单；分组顺序、页签标签仍由分组元数据给出。
- **页面重排（取代 ADR-0047 的样式决策）**：
  - `All` 页真正画出分组标题，组间空一行；分组页不重复标题。
  - 选中行 = 左侧 `▎` accent 竖条 + 粗体名称，不再整行 `selectedBg`；模板页同形。
  - 搜索并入页签行右侧（`> query`），不再独占一行灰带；输入即搜索、可打印字符进查询的键位不变。
  - 说明区固定在列表底部（一条分隔线下、页脚上方）的独立窗格，不随选中行移动（老板 2027-01-02：「描述每次移动都在下方出现，看起来好难看」）：第一行 summary（不重复 label），第二行 `from <层> (<环境变量>) · applies …` 与四层取值压缩一行；env 遮蔽警告出现时占第三行。行内值用人类可读形式（`20.0 MiB`、`300s`、`7d`），原始值在四层取值里仍逐字打印。
- 键位、写字边界、四层优先级、shell 配对、快捷键录制全部不变；`docs/preview-frames.txt`、README 截图与设置页说明随改动重出，`docs/configuration.md` 的键表改由 schema 生成或指向 schema。

## 后果

- schema 文件成为公开发布物：改键名、删键是 breaking change，走次版本；`x-` 注解是本包的扩展词汇，外部编辑器只读标准部分也能补全与校验。
- 旧文件没有 `$schema` 也能用，页面不为此出警告；任何一次由扩展发起的保存都会把引用写回去。
- ADR-0047 的「一张表说完全部」升格为「一份 JSON Schema 说完全部」，其样式段落被本 ADR 取代，交互键位段落继续有效。
- 实施注记：schema 经 `import schemaDocument from "./pretty-task.schema.json" with { type: "json" }` 进包（tsconfig 加 `resolveJsonModule`），esbuild 把它内联进 bundle，运行时不读文件系统；派生入口是 `src/config/settings-schema.ts`（`PRETTY_TASK_SCHEMA_ID`、`SETTING_LEAVES`、`isValidSettingValue`）。`SettingKey` 联合类型仍手写（TS 类型无法从 JSON 派生），运行期未知键由 `settingLeaf` 抛错兜底。
