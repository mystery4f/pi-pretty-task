# 0071 — 源自定义自启动条件：`autostartWhen(context)`

## 状态

已接受（2026-12-30）

## 背景

- ADR-0070 的自启动声明把条件词表写死在 `<stem>.autostart.json` 的 `when` 上：只有 `env`（非空）和 `path`（存在）两个数据谓词。有些条件天然是代码问题——读源自己配置格式里的开关、看某个文件的内容、组合项目状态——每来一种就往侧车词表加一个键，词表会一直膨胀且永远不够。
- ADR-0070 的 Considered Options 把“声明写在源模块里”判了弃：读模块声明必须先 import，绕过信任闸门；prompt 文案也不该进代码。票 #109 要求条件本身允许源自定义，但信任闸门和“不轮询、不联网”的约束不变，循环字段仍然不进代码。

## 决策

### 契约字段

- `WakeSource` 新增可选方法：
  ```ts
  export interface WakeSourceAutostartContext {
    readonly cwd: string;
  }
  autostartWhen?(context: WakeSourceAutostartContext): boolean | Promise<boolean>;
  ```
  `cwd` 是求值时的会话目录；源自己的目录、固定参数、时间从工厂 `ctx` 闭包拿。
- 返回值只认布尔（或解析成布尔的 Promise）：`true` 算条件成立；`false` 与任何非布尔值算不成立。想给原因就 `throw new Error(...)`，message 进日志与 `problem`；不做 `{ ok, reason }` 式的对象返回。
- 可选成员是兼容改动（契约注释原话），`WAKE_SOURCE_API_VERSION` 保持 1；`checkSourceShape` 在 `autostartWhen` 存在但不是函数时返回形状错误（`source autostartWhen must be a function when present`）。
- 工厂保持同步、无副作用：`autostartWhen` 只在宿主调用时执行，发现/加载阶段不调。

### 和侧车声明的关系

- `.autostart.json` 仍然必须有，仍然只管 `loop` 字段（`prompt`、`name`、`params`、`guard`、`maxFires`、`expiresIn`）：prompt 文案继续不进代码（ADR-0070）。
- 条件 = 侧车 `when`（缺省算真）与 `autostartWhen` 返回值（没写这个方法算真）的合取，两边都真才成立。任一为假 → 走 ADR-0070 的“条件不成立”分支（在听的匹配循环 `unlisten`，记录保留）。
- 没有 `.autostart.json` 的源不调 `autostartWhen`（没有声明就没有循环可建）；只写 `autostartWhen` 不产生任何行为。

### 求值与实例

- 求值点仍是 ADR-0070 的两个：会话 `attach`（恢复已有循环之后）与 `reload`（重建监听之后）；不轮询、不加定时器、不联网（契约文档性约束，宿主不强制）。
- 只对 `loaded`（已过信任闸）且声明有效（`autostart.status === "ok"`）的源调用。
- 调的是加载时工厂产出的**基础源对象**上的 `autostartWhen`（固定参数那份）；`loop.params` 选别的实例不改变条件求值，也不把 `params` 传给 `autostartWhen`——同一份声明换 `params` 不改变条件结果。
- 宿主 `await` 最多 `AUTOSTART_CONDITION_TIMEOUT_MS = 3000`（写死常量，不加设置键）；超时按不成立处理。

### 失败语义

- 同步 throw、Promise reject、返回非布尔、超时 → 条件算不成立；日志记一行（`could not evaluate autostart condition for <sourceId>: <原因>`），`wake_sources` 的 `autostart.problem` 显示原因；源本身照常加载、照常出事件，不 skip、不 invalid。
- 侧车声明本身无效时不调（已标 `autostart.status = "invalid"`）。

## Considered Options

- `{ ok: boolean, reason?: string }` 对象返回（弃）：多一层壳；`throw Error` 已能带原因。
- 源返回完整自启动声明（含 prompt 等循环字段）（弃）：重复 ADR-0070 弃掉“prompt 进代码”的决定。
- 源只给条件、不写侧车（弃）：循环字段必须另找落点；侧车继续做声明的单一落点。
- 每个循环实例各调一次（按 `params` 区分）（弃）：同一份声明因 `params` 不同得出不同条件，难解释且无需求。
- 超时做成设置（弃）：多一个设置键；3 秒对本地文件/环境判断够用，不够以后按 ADR 调。
- 条件支持返回原因文本/枚举（弃）：只有成立/不成立两态，原因走日志与 `problem`。

## 后果

- 源作者可选在返回对象上写 `autostartWhen(ctx)` 表达数据谓词写不出的条件；老源零改动。
- 条件坏了（抛错/超时/返回怪值）不影响源的正常事件流，只在自启动上表现为不成立并留痕。
- `wake_sources` 的 `autostart` 形状不变（`met`/`loopId`/`problem` 仍是 ADR-0070 的定义），只是多了一个条件来源。

## 实现者必须测试与文档化的清单

### 测试

- 形状：`autostartWhen` 是函数通过；存在但非函数（字符串/对象/boolean）→ 形状错误；`apiVersion` 保持 1，未写该方法的旧源行为不变。
- 求值：没有 `.autostart.json` 时不调 `autostartWhen`；声明有效且 `when` 缺省/成立、`autostartWhen` 同步返回 `true` 与 Promise 解析为 `true` → 建循环并 listen；返回 `false` → 不建；返回非布尔（`"true"`、1、undefined）→ 不成立且有 `problem`；侧车 `when` 为假时即使函数返回 `true` 也不成立；函数同步 throw、reject、假时钟推到超时 → 不成立、日志有一行、`autostart.problem` 有原因、源仍 `loaded` 且 watch 照常可用。
- 实例：声明 `loop.params` 指向异参实例时，条件仍由基础对象求值，换 `params` 不改变结果。
- 重载：`reload` 后 `autostartWhen` 重新求值（返回值随外部状态假→真建/听，真→假停听留记录）；模块被 `reuse` 命中时 `autostartWhen` 仍在复用句柄上可用。
- 列表：`wake_sources` 的 `autostart` 形状不回退，`problem` 覆盖到条件求值失败。

### 文档

- `README.md`：自启动一节补 `autostartWhen(ctx)` 的形状、返回值、与 `when` 的合取、失败语义、基础对象求值。
- `GLOSSARY.md`：自启动声明词条补源自定义条件一句。
- `skills/pretty-task-sources/SKILL.md`：例子加 `autostartWhen`，注明只在宿主求值点调用、不联网、有 3 秒超时。
- `src/sources/contract.ts` JSDoc：`autostartWhen` 语义、context 只有 `cwd`、抛错冒泡到 `problem`。
- 文档索引行 + `updated` 日期。

## 相关

- [ADR-0070](0070-source-autostart-declaration.md)（自启动声明、求值点、`wake_sources.autostart`）
- [ADR-0059](0059-per-loop-params-select-a-source-instance.md)（源实例与 `params`）
- [ADR-0065](0065-source-level-params-config.md)（源固定参数）
- 工单 #109（本 ADR 对应票）
