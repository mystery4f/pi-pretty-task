# 0070 — 唤醒源自启动声明：旁挂 `.autostart.json`

## 状态

已接受（2026-12-30）

## 背景

- 会话启动（`attach`）与源重载（`reload`）只恢复“记录里 `listening: true` 的事件循环”，没人听过的源永远不会 `watch()`（票 #106，见 `src/index.ts` 启动链路与 `src/tasks/loop/event-runtime.ts` 的 `attach` / `restore`）。
- 事件循环记录写在会话目录的 `.pi/tasks/<sessionId>/tasks.json`，**每个会话一份**：上个会话建的循环，新会话里根本不存在。所以“自动启动”不能只在 `EventLoopTask` 上加一个条件字段，必须有会话之外的东西带着声明。
- 源的固定参数已经有先例：源旁挂 `<stem>.params.json`，数据不是代码，不在信任哈希里（ADR-0065）。自启动声明沿用同一种落点。

## 决策

### 声明放在哪

- 源文件旁挂 `<源文件名去掉 .ts>.autostart.json`（与 `.params.json` 同目录、同命名规则；只对 `.ts` 源成立）。
- 仅项目级与用户级源有文件可挂；内置源无文件，不支持。
- 文件是纯数据、严格 JSON（可带 BOM），不参与信任哈希、不需要信任即可读取；未知键一律视为无效（挡住拼写错误）。
- 声明无效时**不连坐源**：源照常加载，声明被忽略并带原因出现在 `wake_sources` 的 `autostart` 字段和日志里（固定参数配错会让源 `invalid-config`，这里不学它：启动器坏了不该断掉事件流）。

### 声明内容

```json
{
  "when": { "env": "MY_FLAG", "path": ".git" },
  "loop": {
    "prompt": "把新增的记录汇总发我",
    "name": "盯住某目录",
    "params": { "channel": "general" },
    "guard": { "path": ".tmp/ready" },
    "maxFires": 10,
    "expiresIn": "24h"
  }
}
```

- `when`（可缺省；缺省即恒成立）：一个对象，键只允许两个，都是字符串：
  - `env`：环境变量名。会话进程里该变量存在且非空 → 成立。
  - `path`：路径，相对路径按会话目录解析；`stat` 成功（存在）→ 成立。绝对路径照用。
  - 两个都写 → 同时成立才成立。只认这两种纯数据谓词，不跑命令、不联网。
- `loop`（必填）：`pretty_task_loop_create_event` 的字段子集：`prompt`（必填、非空）、`name`、`params`（循环的源实例选择器，按 `normalizeWakeParams` 校验，≤4096 字节）、`guard`、`maxFires`、`expiresIn`。不允许 `schedule`、`source`、`command`、`listen`。
- `loop.params` 是循环的选择器，和旁边 `.params.json` 里的固定参数是两回事，互不影响。

### 求值时机与语义

- 求值点只有两个：会话 `attach` 时（源加载完、恢复已有循环之后），和 `reload` 结束时（重建完已有监听之后）。不轮询，不做定时器。
- 只对**已加载（`loaded`）**的源求值；`pending`（等信任）/`skipped` 的源不触发。
- 对于每个带有效声明的已加载源：
  - 条件成立：找本会话里 `autoStartFile === 声明文件路径` 的事件循环。
    - 没有 → 用声明里的 `loop` 建一个事件循环（`trigger.source = 源 id`，记下 `autoStartFile`），随即 `listen`。
    - 有、状态 `running` 且 `listening: false` → `listen`。
    - 有、状态 `paused` / `completed` → 不动（用户的暂停/结束算数）。
  - 条件不成立：该循环存在且 `listening: true` → `unlisten`（记录与 prompt 保留）；其余不动。
- 失败不抛：建/听/停听的异常按“源恢复失败”的同一路 `log`（`could not autostart …`）并记在会话内存里，`wake_sources` 的 `autostart.problem` 能看到；`attach` / `reload` 继续。
- 键是声明文件路径：一个声明最多管一个循环。同一会话里用户手动删掉这个循环，只要声明还在、条件仍成立，下一次 `reload` 会再建一个并开始听。要永久停：删声明文件或把 `when` 改成不成立，然后 reload。
- 改声明只影响**之后新建**的循环：已存在的自动循环不会被改写（`prompt`、`params`、`guard` 等保持建档时的值）；新会话自然按新声明的值建。
- 删除/改名声明文件：已有循环记录保留，从此就是普通事件循环；条件由真变假时该循环会先被 `unlisten`。
- 多会话不引入锁：各会话各自建自己的循环记录；`exclusive` 源被别的会话占着时，`listen` 照旧按 `listen` 现有路径失败（记 `problem`），不重试不抢占。

### 记录与呈现

- `EventLoopTask` 新增可选字段 `autoStartFile?: string`（声明文件绝对路径）：随任务文件持久化，`eventLoopKind.decode` 校验为字符串；不升任务文件版本号（和 ADR-0056 加可选字段同例）。
- `WakeSourceEntry` / `WakeSourceListing` 新增可选 `autostart`：声明存在时给出 `{ status: "ok", met, loopId?, problem? }` 或 `{ status: "invalid", reason }`；`met` 是本次求值结果，`loopId` 是本会话里匹配到的循环，`problem` 是最近一次失败的说明。
- 不新增工具、参数、设置键、环境变量。
- 面板：不为自动循环单独做样式；它就是一个普通事件循环行，名字来自声明的 `name` 或 `prompt` 首行。

## Considered Options

- 条件写在 `EventLoopTask` 上（弃）：循环记录是会话目录的，新会话没有记录可恢复，等于没做。
- 项目级单文件 `.pi/pretty-task/autostart.json` 列多条监看（弃）：和源脱节，源删了声明还在；跟着源走更自然，也和 `.params.json` 同一套发现逻辑。
- 声明写在源模块里（`export const autostart`）（弃）：要导入模块才能读，绕过信任边界；prompt 这类用户文案也不该进代码。
- 条件支持 `command`（弃）：加载时跑命令，无信任门槛；循环自己的 `guard` 已经能按命令闸门拦 fire，条件是粗粒度的开/关。
- 手动删循环后加墓碑防重建（弃）：多一份状态；删/改声明文件就是明确的永久关闭手段。
- 改声明时同步改写已有循环（弃）：一次加载就把用户手动 `loop_update` 过的 `prompt` / `maxFires` 覆盖掉。

## 后果

- 用户/源作者：在源旁放一个 `.autostart.json`，满足条件的新会话自动建循环并开始听，不满足条件的项目/机器上完全不动作；不写声明则行为与今天一模一样。
- 误配声明只影响这个源的自启动，源本身照常出事件；`wake_sources` 能看出声明状态与是否成立。
- 删声明≠删循环：已建的循环要手动 `loop_delete`（或先删声明再让条件变假触发 `unlisten`）。

## 实现者必须测试与文档化的清单

### 测试

- 解析：合法声明；`when` 缺省；`env` / `path` 非字符串；未知顶层键、未知 `when` 键、未知 `loop` 键；`loop.prompt` 缺失/空白；`loop.params` 超限或非对象；`loop` 里出现 `schedule`/`source`/`command`/`listen`；带 BOM 的文件。
- 条件求值：`env` 存在非空 / 未设 / 空串；`path` 相对会话目录存在 / 不存在 / 绝对路径；两条同时写（一真一假 → 假）。
- 启动与重载（集成）：条件成立 → `attach` 后会话里有一个 `listening: true` 的事件循环且 `autoStartFile` 指向声明文件；条件不成立 → 不建循环；`reload` 时条件由假变真（建目录后 reload）→ 新建并听；真变假（删目录后 reload）→ 循环 `listening: false` 记录仍在；已有 `running` 且 `listening: false` 的自动循环 → 条件成立时被 `listen`；`paused`/`completed` 的自动循环不被改；同会话删掉自动循环后 `reload` 且条件仍成立 → 再建一个；条件不成立时删掉循环 → 不再建。
- 无效声明：源仍 `loaded`，`wake_sources` 里该源 `autostart.status = "invalid"` 并带原因；不留循环。
- 声明文件变化：`reload` 后新条件立即参与求值；改 `loop.prompt` 不会改已有循环的记录；新会话按新声明建。
- 默认不变：没有 `.autostart.json` 的源，`attach` / `reload` 行为与现有测试全绿一致。
- 失败路径：建循环或 `listen` 抛错（如非法 `guard`、`exclusive` 源被占）→ `attach`/`reload` 不抛，日志有记录，`wake_sources` 的 `problem` 有原因。
- 任务记录：`autoStartFile` 持久化往返；`decode` 拒绝非字符串的 `autoStartFile`；不含该字段的旧记录照常解码。
- 复用路径：源模块被 `reuse` 命中时，声明仍被读取并随条目带出。
- 列表：`wake_sources` 的 `autostart` 字段在 ok / invalid / 缺声明三种情形的形状。

### 文档

- `README.md`：事件循环/唤醒源一节写 `.autostart.json` 的形状、条件语义、求值时机、删声明与删循环的区别；`wake_sources` 工具的说明提到 `autostart` 字段。
- `GLOSSARY.md`：新增“Autostart declaration / 自启动声明”词条。
- `skills/pretty-task-sources/SKILL.md`：源旁两种侧车文件的区别（`.params.json` 是固定参数，`.autostart.json` 是自启动声明），一份可抄的样例和验证步骤。
- `src/sources/contract.ts` 的 JSDoc：提一句源旁可放 `.autostart.json`，指向本 ADR。
- `.llm-wiki/wiki/syntheses/pi-pretty-task-文档索引.md`：加本 ADR 行并更新 `updated`。
- `docs/preview*`：面板未变，不重新生成；若实现时改了面板文字再按流程重生成。

## 相关

- [ADR-0056](0056-wake-sources-are-zero-import-factories.md)（唤醒源与事件循环记录）
- [ADR-0059](0059-per-loop-params-select-a-source-instance.md)（源实例 `params`）
- [ADR-0065](0065-source-level-params-config.md)（`.params.json` 侧车先例）
- [ADR-0068](0068-create-event-listen-true.md)（`create_event` 的 `listen: true`；当时注明与 #106 不冲突）
- 工单 #106（本 ADR 对应票）
