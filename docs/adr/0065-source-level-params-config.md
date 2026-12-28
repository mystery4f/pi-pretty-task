# 0065 — 源级固定参数：源文件旁的 `<stem>.params.json` 提供默认 params，按浅合并与 loop params 合成生效参数

## 状态

已接受（2026-12-28）

实现 #104，补全 [ADR-0059](0059-per-loop-params-select-a-source-instance.md) 的按 loop 传 `params`：同一份源既可以被不同 loop 用各自的 `params` 选择实例，也可以有一份源级固定默认值，让所有 loop 共享同一组基础配置（例如 owner、默认仓库、轮询间隔），只在个别 loop 上覆盖其中几项。

部分修订 ADR-0059 的两处表述：有源级配置文件时，发现阶段的工厂调用收到固定参数（而不是 `ctx.params === undefined`）并兼任默认实例；实例身份的参数改为「源级固定参数与 loop 参数浅合并后的生效参数」。`WAKE_SOURCE_API_VERSION` 保持 1，loop 记录格式不变。

## 背景

ADR-0059 让 `ctx.params` 完全由每个 loop 的 `params` 决定。真实使用里有另一种常见形状：同一份源所有 loop 都需要相同的基础配置（owner、租户、轮询间隔、API 基址等），只有仓库或群 id 按 loop 不同。没有源级配置时，每个 loop 都要重复写一遍完整参数；改一个公共默认值要逐条改 loop，漏改的 loop 会悄悄连到旧配置。

这层默认值属于源文件所在的配置，不属于某条 loop 记录：它应当和源文件一起被读取、校验，在 reload 时重新生效，而不是复制进每条 loop 记录里。

## 决策

### 配置文件位置与形状

- 路径固定为源文件同目录下的 `<stem>.params.json`：把 `.ts` 源文件的扩展名换成 `.params.json`。
  - 用户级：`~/.pi/agent/pretty-task/sources/github.ts` 对应 `~/.pi/agent/pretty-task/sources/github.params.json`。
  - 项目级：`<project>/.pi/pretty-task/sources/github.ts` 对应 `<project>/.pi/pretty-task/sources/github.params.json`。
  - 源文件名带点（如 `github.issues.ts`）时按完整 stem 派生为 `github.issues.params.json`，不截断。
- 不选裸 `<stem>.json`：源目录里可能已有用户自己的数据文件或凭据文件（`ctx.dir` 指向同一目录），裸 `.json` 会在升级后被误当配置读取。`.params.json` 后缀把用途写死，也不与源旁的其它 JSON 文件混淆。
- 配置文件只对文件型源（user / project 两层的 `.ts`）生效；内置源没有文件路径，不读配置。没有同名 `.ts` 源的 `.params.json` 被忽略，不报错；`.params.json` 不是源文件，扫描器只认 `.ts`，不会产生额外源条目或重复 id。
- 文件内容是一个顶层普通 JSON 对象，对象本身就是固定参数，没有再包一层 `"params"` / `"defaults"`。示例：

```json
{
  "owner": "acme",
  "repo": "default-repo",
  "filters": { "state": "open" }
}
```

- 文件按 UTF-8 严格 JSON 解析（允许开头 BOM，与信任清单一致；不支持注释、尾逗号或 JSON5）。顶层必须是普通对象，`null`、数组、标量都非法；空对象 `{}` 合法。
- 固定参数与 loop 参数走同一套校验与规范化（ADR-0059）：只允许纯 JSON 值（`null`、布尔、有限数字、字符串、数组、普通对象），键按递归字典序排序后序列化，规范化 JSON 的 UTF-8 字节数不超过 4096。`normalizeWakeParams` 的错误文案直接复用，指出具体字段路径或超限字节数。
- 配置文件是数据，不是第二个源：不能改源 `id`、`describe` 或 `apiVersion`，函数与形状仍由 `.ts` 文件的工厂返回；配置本身不执行代码。

### 生效参数与浅合并

- 源加载时得到该源的固定参数 `fixed`（配置文件缺失为 `undefined`）。某条 loop 的生效参数按下面规则合成：
  - 没有配置文件：沿用 ADR-0059，#86 行为逐字不变——loop 有 `params` 时生效参数就是 loop 的 `params`，没有时是 `undefined`（旧无参数实例）。
  - 有配置文件：生效参数是 `fixed` 与 loop 自己的 `params ?? {}` 的**浅合并**，loop 参数同名键胜出；配置文件存在时生效参数始终是一个对象（哪怕两边都是 `{}`）。
- 浅合并只处理顶层键：嵌套对象与数组整体替换，不做深合并。示例：配置 `{"owner":"acme","repo":"default","filters":{"state":"open","labels":["bug"]}}` 加 loop 参数 `{"repo":"api","filters":{"milestone":"v2"}}`，生效参数是 `{"filters":{"milestone":"v2"},"owner":"acme","repo":"api"}`；`filters` 整个被 loop 的值替换，配置里的 `state` / `labels` 不会保留。
- 合并后的生效参数同样做规范化并检查 4096 字节上限：`ctx.params` 是深冻结的规范化对象，与 ADR-0059 一致。配置文件本身与 loop 参数各自都合法但合并后超过 4096 字节时，在实例解析时报错，错误说明该源、loop 和上限，不截断、不静默丢键。
- 源实例身份仍是 `(sourceId, canonical params)`，这里的 params 是**生效参数**：生效参数规范化相同的一组 loop 共享一个实例（一次工厂调用、一个 `watch()`、一份 `ctx.state`、一条 presence），不同生效参数各自一个实例。配置文件不会产生新的源 id，也不会触发重复 id 冲突；同 id 多源文件之间的 `builtin > user > project` 冲突规则不变。
- 空对象规则沿用 ADR-0059：没有配置文件且没有 loop 参数走旧的无参数身份（`ctx.params === undefined`，watch 键是裸 `sourceId`，旧 state / presence 路径不变）；配置文件存在但内容为 `{}` 且 loop 无参数，是显式 `{}` 参数实例，不等同于无参数身份。
- loop 记录只存 loop 自己写的 `params`，不把源级固定参数或生效参数写回 `EventLoopTask`。`loop_list` / `describeLoop` / 面板 event loop 行仍显示 loop 自己的 `params`（仅存在时）；生效参数通过 `ctx.params`、实例标签、presence 记录与状态路径体现。这样改配置文件不会修改或重写 loop 记录，reload 时对所有 loop 统一重新计算生效参数。

### 发现阶段、实例与状态

- 有配置文件时，发现阶段对源文件的那一次工厂调用（ADR-0059 里原本固定 `ctx.params === undefined`）收到固定参数的深冻结规范化对象 `ctx.params = fixed`，并兼任「loop 没有自己的 params」时的默认实例；没有配置文件时保持 `ctx.params === undefined` 并兼任旧无参数实例。
  - 因此配置源的基础句柄身份是 `(sourceId, canonical fixed)`，它的 state store 路径与 presence 路径按参数实例规则（带哈希后缀）走；只有「无配置文件且无 loop 参数」才保留旧的裸源 id 路径。
  - 某条 loop 的生效参数与源的基础句柄规范化相同时（典型是 loop 没写 params，或显式覆盖成与默认相同的值），直接复用基础句柄，不再多调一次工厂；生效参数不同时按 ADR-0059 `spawnInstance(生效参数)` 创建独立实例。每个不同的生效参数身份每会话恰好一次工厂调用、一个 `ctx`、一次 `watch()`、一次 `stop()`、一条 presence。
- `ctx.params` 就是生效参数：有参数实例（包括只来自配置文件默认值的实例）是深冻结规范化对象，无配置文件且无 loop 参数时是 `undefined`。工厂阶段 `ctx.log/notify/poll/state` 仍抛错；工厂返回值仍过 `checkSourceShape` 且 `id` 必须等于发现阶段的 `sourceId`。
- 事件路由、按实例引用计数、每 loop 去重窗口、忙时挂起合并、30 秒地板与唤醒文本都不变；事件只投给订阅该生效参数实例的 loop。去重、loop 记录、`pendingWakeKeys` 仍按 loop 各自独立。
- 监听者展示沿用现有读模型：presence 记录带生效参数，面板与 `/pretty-task-test-source` 按生效参数分组显示监听者；不新增面板区域、工具、命令、设置项或环境变量。`/pretty-task-test-source --listen` 走同一个单源检查与隔离试跑路径，因此也应用源级固定参数（无 loop 参数时的生效参数就是固定参数）；配置非法时与其他加载失败一样拒绝试跑并显示原因。

### 校验、错误报告与信任

- 配置读取与校验和源检查走同一处单源检查（loader 与 `/pretty-task-test-source` 的试跑共用）：先读源文件并做项目源信任检查，项目源未信任或信任已变时仍返回 `trust-required` / `trust-changed`（此时不读也不报配置文件问题）；对已可信源，在 import 与调用工厂之前读取并校验 `.params.json`，通过后把固定参数交给工厂。
- 配置文件缺失是正常状态，不警告、不报错。配置存在但读取失败、JSON 解析失败、顶层形状不对、参数校验失败或超限时，该源以 `WakeSourceEntry.code = "invalid-config"` 进入 `skipped`，`reason` 带配置文件路径和具体错误（如 `github.params.json: ...`），沿用现有的 notice / log / notify 路径；不创建该源的上下文、不 import、不调用工厂，其它源照常加载，不影响主扩展。
- 校验失败的源在面板来源区与 `/pretty-task-test-source` 里按现有 `skipped: reason` 展示，不另开错误通道。配置和 loop 参数合并后超过 4096 字节属于实例解析错误：`listen` 抛出教学文案的 `LoopInputError` 且 loop 保持未监听、不写 presence；reload 时按下方规则保留旧实例并记入报告。
- 信任只约束代码执行：项目源仍必须信任 `.ts` 源码文件；`.params.json` 是数据，不单独进信任清单，也不计入源码的信任 hash。只改配置文件不会让一个已信任的项目源变成 `trust-changed`；源码文件改动仍照旧失效信任。配置在源码可信后才读，未信任的源不会因为配置内容改变状态。

### 凭据边界

- `.params.json` 与 loop 的 `params` 同样禁止放凭据：文件通常在项目里随源码提交，生效参数还会写进 presence、实例标签和错误/展示文本。令牌、密码、cookie、API key 一律放环境变量，或放源文件旁由源在 `watch()` 里经 `ctx.dir` 读取的凭据文件（项目级目录不要放密码，凭据优先放用户级目录）。
- 插件不扫描也不拦截疑似密钥（与 ADR-0059 同理由：无法可靠检测，且会误伤普通字段）；这条约束写进契约文档、README 和随包技能。

### 重载行为

- 配置文件不设文件监听，不热重载；只在正常源加载时机重新读取：`session_start` / `attach`、`/pretty-task-reload-sources`、`/reload`。每次加载都重新读配置文件，改完配置显式 reload 才生效，与 ADR-0056 / ADR-0057 的重载模型一致。
- 源是否变化同时比较源文件身份与固定参数：`(layer, file, hash)` 相同但规范化固定参数不同（配置文件新增、删除或改值）也算 `changed`，进入现有 changed 重建流程；两者都相同才是 `unchanged`，沿用旧句柄，不重调工厂、不重新 `watch()`。
- changed 源已有活动监听时，运行时用新源的固定参数和每条 loop 记录里的原始 `params` 重新计算生效参数，按新的生效参数身份给监听中的 loop 分组：
  - 同一组 loop 共享一个目标实例，保留全部 `loopIds`；新生效参数与旧实例相同也按现有 changed 流程重建（先建新、`reloadState`、启动新 watch，再停旧实例）。
  - 生效参数变化时使用新的实例键、presence 路径与 state 路径；旧实例在最后一个 loop 移走后停止并删旧 presence；旧 state 文件保留在磁盘上不删除，新实例按新路径建立/续读自己的状态。
  - 多个旧实例因配置变化汇合到同一个新生效参数时合并成一个实例与一份 loopIds、一条 presence；不能出现两个同键 watch。
  - 新源基础加载失败（含配置非法）或某个新实例工厂失败时，失败范围保留旧实例继续跑并记入 `kept` / `failures`（单个实例失败只保留该实例的旧 watch，其它实例照常换新），与 ADR-0059 的 reload 失败语义一致；修好后再 reload 生效。
- 删除源时停掉该源所有生效参数实例并删除各自 presence，行为不变。`SourceReloadReport` 字段不新增：配置变化归入 `changed`，失败归入 `failures` / `kept`，`listening` 列出各实例可分辨的生效参数标签；`loop_list` 等展示的 loop 记录仍是原始 loop 参数。
- 无配置文件源的旧 state / presence 路径和重载行为保持逐字不变。配置文件删除后，没有自己 `params` 的 loop 回到裸 `sourceId` 旧身份与旧 state 路径，有自己 `params` 的 loop 回到纯 loop 参数实例；它们都作为 `changed` 重建。

## Considered Options

- **裸 `<stem>.json` 当配置文件（弃）**：源目录中已有数据/凭据 JSON 时会被误读，升级后可能悄悄改变生效参数或让源加载失败；`.params.json` 后缀显式且不冲突。
- **每个源一个目录放 `params.json`（弃）**：把现在扁平的 `sources/*.ts` 变成嵌套布局，扫描、信任、示例都变复杂，不符合「源文件旁一个配置文件」的简单形状。
- **配置文件包一层 `{ "params": { ... } }`（弃）**：多一层无收益的嵌套，还容易与源自己的名为 `params` 的参数键混淆；顶层对象直接就是默认参数。
- **深合并嵌套对象（弃）**：哪些数组/对象该合并、哪些该替换会变成隐式规则，难以预测；浅合并规则一条就能说清，loop 要整体替换嵌套值。
- **配置非法时忽略配置、按无配置继续加载（弃）**：源可能期待默认值存在（例如没有 owner 就会扫错范围），静默继续比明确跳过更危险；按单源 `skipped` 报清楚，其它源不受影响。
- **把生效参数写进 loop 记录（弃）**：改配置就得改写所有相关 loop，reload 变成修改用户记录；保留 loop 原始参数、加载时合成生效参数，配置才真正是源级默认值。
- **把配置内容计入项目源信任 hash（弃）**：信任闸门是执行代码前的检查，JSON 不执行；配置是源的数据，按数据校验并在显式 reload 生效即可，只改配置不应逼用户重新信任源码。
- **把配置热监听起来自动生效（弃）**：现有源目录本来就不热重载（ADR-0056），统一走显式 reload，避免文件写到一半或半套配置生效。
- **为配置新增 `ctx.defaults` 或升 API v2（弃）**：`ctx.params` 已经承载生效参数，加新成员或升版本没有收益；保持 `WAKE_SOURCE_API_VERSION = 1`。

## 后果

- 新增用户可见能力：源旁可选 `.params.json` 提供固定默认参数，loop 参数按顶层键覆盖；不新增工具参数、设置项、环境变量、命令、`USAGE_SPEC` 或工具文字，工具文字 18,000 字符护栏不变。
- 实现面（实现时做）：`src/sources/` 增加配置路径派生与读取/校验/浅合并/生效参数 helper（复用 `src/sources/params.ts` 的规范化与身份函数）；`src/sources/check.ts` / `loader.ts` 在信任检查后、import 前读取校验配置，把固定参数交给发现阶段工厂并随句柄/快照保留，新增 `invalid-config` 错误码，重载比较纳入固定参数；`src/sources/contract.ts` 更新 `ctx.params` 与配置说明；`src/sources/handle.ts` / `state.ts` / `presence.ts` 沿用生效参数身份与路径；`src/tasks/loop/event-runtime.ts` 由「loop 原始 params」改为「配置固定参数 + loop 原始 params 的生效参数」计算实例身份、订阅、presence 与 reload 重建（含实例汇合与失败保留）；`src/sources/trial.ts` 复用同一检查并应用固定参数；`src/ui/wake-source-view.ts` / `source-commands.ts` 沿用 presence 里的生效参数和 skipped reason，不新增 UI 面。
- loop 记录 schema、`create_event` 工具参数、`loop_list` / 面板 event loop 行的原始参数展示、去重与唤醒文本均不变；旧状态文件与旧 loop 记录无需迁移，无配置源行为逐字不变。
- 这是用户可见能力变更，实现落地时按 AGENTS.md 的版本与发布规则随实现更新 README 并随发布升版（本 ADR 只定设计与测试/文档清单，不改 `src`）。
- 使用者需要知道一条新约定：配置文件与 loop 参数都不得含凭据；凭据继续走环境变量或源旁凭据文件。

## 实现者必须测试与文档化的清单

### 测试

- 路径：`<stem>.params.json` 与源文件同目录派生（含多点文件名），用户级与项目级一致；没有配置文件的源行为与今天一致；无关 `.json` 不被读取；`.params.json` 不被当源扫描、不触发重复 id；无同名源的配置文件被忽略；内置源无配置。
- 形状与校验：顶层普通对象、`{}`、带 BOM 的合法 JSON 通过；非法 JSON、顶层 `null` / 数组 / 标量、读取失败、超 4096 字节都以 `invalid-config` 跳过该源，`reason` 含配置路径与具体错误；配置错误的源不 import、不调工厂、不创建上下文；其它源照常加载；项目源未信任时不读配置且保持 `trust-required` / `trust-changed`。
- 浅合并：loop 同名键胜出；顶层合并；嵌套对象与数组整体替换、不深合并；仅配置默认值生效；配置 `{}` 加无 loop 参数得到显式 `{}` 参数实例，与无配置文件无参数身份（`ctx.params === undefined`、裸 id 键、旧 state 路径）区分；合并后规范化、深冻结；合并后超过 4096 字节在 `listen` 报教学错误且 loop 保持未监听、无 presence。
- 实例与身份：配置源发现阶段的工厂调用收到固定参数对象（深冻结规范化）并作为默认实例；无配置源发现阶段仍是 `ctx.params === undefined`；loop 无参数或显式覆盖成与默认相同生效参数时复用默认实例、只调一次工厂、只 `watch()` 一次；不同生效参数各建实例、`ctx.params` 各自正确、互不串事件；状态与 presence 路径按生效参数哈希走，只有无配置无参数保持旧路径；同源不同 loop 的原始 `params` 记录不被改写。
- 事件与兼容：同一配置源的不同生效参数实例之间事件不串；共享同实例的 loop 各自去重、各自唤醒；去重窗口、忙时挂起、30 秒地板、唤醒文本、`WAKE_SOURCE_API_VERSION === 1`、不读 `ctx.params` 的旧源、既有 wake source / event loop 测试全部保持绿。
- 重载：配置新增 / 修改 / 删除只在显式 reload（含 `/reload` / `session_start`）生效；源文件和配置都没变时复用旧句柄不重调工厂；只改配置也归 `changed` 并用新固定参数重建实例；活动 loop 的 `loopIds`、presence 与状态路径随生效参数迁移，多个旧实例汇合到同一新生效参数时合成一个 watch；配置删除后无 loop 参数回到裸源 id 旧身份与旧路径；配置非法或新实例工厂失败时保留旧实例并进 `failures` / `kept`，其它源与其它实例不受影响；删除源停掉所有实例并删各自 presence；报告 `listening` 标签可分辨。
- 试跑与信任：`/pretty-task-test-source --listen` 应用源级固定参数且仍不写真实状态/去重/presence；配置非法时拒绝试跑并显示原因；已信任项目源只改配置 reload 不会变成 `trust-changed`，改源码文件仍要求重新信任。

### 文档

- `README.md`：event loop / wake sources 小节说明源文件旁 `<stem>.params.json` 的位置、顶层对象形状、浅合并与 loop 覆盖示例、显式 reload 生效、非法配置表现、凭据不得入内；不新增工具或工具参数，工具表无需加行（若改动 `create_event` 的参数描述则同步工具表）。
- `skills/pretty-task-sources/SKILL.md`：源级配置文件名/形状/浅合并规则与示例；`ctx.params` 是生效参数；配置校验失败与 reload 行为；凭据边界（配置文件与 loop 参数都不放密钥，凭据走环境变量或 `ctx.dir` 旁的凭据文件）。
- `src/sources/contract.ts` JSDoc：`ctx.params` 说明补上源级固定默认值与 loop 参数浅合并、配置路径、`WAKE_SOURCE_API_VERSION` 不变、不得放凭据。
- `GLOSSARY.md`：更新 Wake source / Wake source instance / params 相关词条，补「Source params config」条目（配置文件路径、固定参数、浅合并与 loop 覆盖、生效参数身份）。
- 文档索引 `.llm-wiki/wiki/syntheses/pi-pretty-task-文档索引.md`：补 ADR-0065 行并把 `updated` 保持在最新决策日期之后；ADR-0056 / ADR-0059 的相关关系写进本 ADR 的「相关」，不改写旧 ADR 的原文决策。

## 相关

- [ADR-0059](0059-per-loop-params-select-a-source-instance.md)：按 loop params 分源实例；本 ADR 在其上加源级固定默认值与浅合并，并修订发现阶段对配置源的 `ctx.params` 与实例身份定义。
- [ADR-0056](0056-wake-sources-are-zero-import-factories.md)：源目录、发现、信任、显式 reload 与 `ctx` 契约。
- [ADR-0057](0057-wake-sources-are-typescript-workspaces.md)：`.ts` 工作区、源码信任 hash 与 reload 报告。
- [ADR-0061](0061-test-source-is-read-only-and-trials-in-isolation.md)：共享单源检查与隔离试跑，本 ADR 的配置检查随该路径复用。
- 工单 #104（本 ADR 对应票）
