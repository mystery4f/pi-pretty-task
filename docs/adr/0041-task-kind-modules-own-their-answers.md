# 0041 — 每种 Task kind 一个模块：记录面归 tasks，页面面归面板

## 状态

已接受（2026-12-07）

## 背景

- 实测：`kind` 判别 131 处、跨 25 个文件。其中跨 kind 的 81 处（面板 62、store 9、tools 8、wake-desk 1、命令 1），kind 内部的 50 处（loop-tasks 21、process-tasks 13、chain-tasks 11、iterations 5）。
- ADR-0036 为待做的 event-loop 手列了 26 处 `kind ===`（跨 10 个文件）与面板 25 处。一份逐处清单之所以要写，是因为没有一处地方能回答「这个 kind 的这类问题」。
- `parseTaskFile`（`src/tasks/base/task-store.ts:384`）被 `src/tasks/base/retention.ts:134` 直接调用，不只 store；所以表不能只从构造器注入。
- `Task` 是封闭联合（ADR-0005），所以「测试里塞第五种 kind 验证 seam」做不到；可编译的验收是穷举表。

## 决策

### 一、两个面，两处住

- 记录面 `TaskKindRecord`（`src/tasks/base/kind.ts`）：`kind`、`decode(value, updatedAt)`、`repair(record, at)`、可选 `settle(records, at)`（跨记录修复，链用它把 `waiting` 的步骤标 `stopped`）。
- 页面面 `TaskKindPage`（`src/ui/panel/kind.ts`）：行词、详情页、详情输入。它要用 `PanelView` 的类型，所以必然住 ui 侧。
- 代价明写：一种 kind 的知识分住两处（tasks 侧与 ui 侧）；换来的是新增一种 kind 从 12 个文件降到 2 个文件加 2 行注册。

### 二、表是穷举的

- `src/tasks/kinds.ts` 是唯一 import 全部 kind 的文件，装配 `Record<TaskKind, TaskKindRecord>`；`parseTaskFile`、`TaskStore`、`retention` 用默认表。
- 类型写成 `Record<TaskKind, …>`：新增一种 kind，编译器点名唯一缺口。
- 不承诺 base 零依赖：现有 6 条 base→kind 边里 3 条是 `import type`，另外 3 条在 `settings.ts`（属于配置搬家，不在本 ADR）。

### 三、跨记录修复是第二个钩子

- 加载路径（`task-store.ts:599-609`）是两段：先 `records.map(repair)`，再一次性 `settle`。链的结束依赖它持有的步骤，单记录钩子表达不了。

### 四、顺序

- 记录层先落（本 ADR 与第一个 PR），面板层第二个 PR；event-loop（#60）随后作为第一个新 adapter。
- 如果 event-loop 落地时这套表不够用，算表设计错了，不迁就需求加字段。

## Considered Options

- **横切：保留按族的文件，把 switch 换成四行数据表。** diff 更小，但新 kind 仍在五张表里各加一行，kind 知识继续分散。
- **构造器注入表。** `parseTaskFile` 的调用者不只有 store（retention 也在用），要把表穿过 TaskSessions、TaskStore、retention 与面板四处，收益为零。
- **测试里塞第五种 kind 验证 seam。** `Task` 是封闭联合（ADR-0005），做不到；用穷举表加一条非空断言代替。
- **外部插件注册 kind。** 没有需求，写进非目标。

## 非目标

- 不做外部 kind 注册机制。
- 不改 Task 记录形状与 store 版本。
- 不改工具文字与面板键位。
- 不动 ADR-0036 的决策；只取代它「逐处清单」的执行方式。

## 后果

- 新增一种 kind：两个文件加两行注册；漏一处是编译错误，不是运行时漏判。
- ADR-0036 里那 26 处与面板 25 处的清单，在面板层 PR 落地后作废（清单背后的决策仍然有效）。
- 工具侧 describe（`process/tools.ts`、`loop/tools.ts`）仍按 kind 判别，留在第二轮。
- 面板层落地时发现两处必须先拆开，才能让表的 import 方向无环：详情渲染器原先把 `renderList` 当兜底，而它在分派保证 kind 与行都存在之后不可达，于是渲染器改成收行、不再回落；`chain-steps.ts`、`foreign.ts`、`actions.ts`（`k`/`a`/`R`/`c` 与尾部滚动）以及挪进 `model.ts` 的 `selectedIndex` 都因此抽出来，它们原先住在 `list.ts`／`input.ts` 里，而那两处现在都要 import 表。

## 手动动作

- 记录层 PR：`src/tasks/base/kind.ts`、`src/tasks/process/kind.ts`、`src/tasks/loop/kind.ts`、`src/tasks/chain/kind.ts`、`src/tasks/kinds.ts`；`task-store.ts` 的 `parseTask`、`interrupt`、`settleOpenChains` 改成查表。
- 面板层 PR：`src/ui/panel/kind.ts` 与 `src/ui/panel/kinds/<kind>.ts`；`format.ts`、`query.ts`、`row-filter.ts`、`detail.ts`、`input.ts` 的判别改成查表。
- event-loop：照 ADR-0036 落地，只补两个文件与两行注册。
