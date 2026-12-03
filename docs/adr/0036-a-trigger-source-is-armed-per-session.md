# 0036 — 事件驱动的 loop 是第三个 Loop 子类：档期由信号写，武装按会话手动开，一台机器只有一个持有者

## 状态

已接受（2026-12-03）

修订记录：同一份票当天被推翻三轮。第一版把外部事件当成 `PromptLoopTask` 上的可选字段（`trigger?`），老板驳回「不能面向需求编程，停下来好好想想设计」。第二版把「事件只是提前档期、`schedule` 永远必填」当定论，被打回后定为「事件到达就是唯一的档期」。第三版落成第三子类，创建与武装各开独立工具——老板逐条答过九问后定稿。

## 背景

ADR-0031 定下了公开面（`pi-pretty-task/sources` 子路径、`TriggerSource` / `TriggerSignal` / `pollSource`）和发现规则（两层 `sources/*.mjs`），但没有说清两件事。

一是谁开始接收：如果 `session_start` 扫到文件就 `watch()`，同一台机器上几个 pi 会话会各接一份，一条外部事件放大成 N 次模型唤醒。`key` 去重救不了——它只在一个 loop 的记录内成立，而每个会话的 loop 记录在自己的 `.pi/tasks/<session>/` 下。

二是模型归属。`LoopBase.schedule: string` 是必填（src/tasks/base/task.ts:223），注释写死了它的不变量：「一个 prompt loop 和一个 cmd loop 共用同一个 pump、同一套 pause/resume/complete、同一个 fire 计数」（src/tasks/base/task.ts:214-217）。事件驱动的 loop 没有 cron 档期，把它塞进 `PromptLoopTask` 只剩两条路：给 `schedule` 编一个假值，或者把它放宽成可选——两条都是把不变量拧弯来迁就需求。

## 决策

### 一、第三子类 `EventLoopTask`

```ts
export interface EventLoopTask extends Omit<LoopBase, "schedule"> {
  readonly kind: "event-loop";
  readonly trigger: { readonly source: string; readonly key?: string };
  readonly prompt: string;
  promptWarning?: string;
  guard?: LoopGuard;
  consecutiveRefusals?: number;
  lastGuardRefusal?: GuardRefusal;
  droppedIterations?: number;
  iterations: Iteration[];
}
```

- `schedule` 从类型上剥掉，不是放宽成可选。`fires`、`maxFires`、`expiresAt`、`nextFireAt`、`lastFireAt`、`missedFires`、`consecutiveFailures`、`error` 全部继承：事件 loop 仍然有档期，只是档期由信号写，不由 cron 写。`schedule` 在另外两支上仍然必填，没有一支出现「必填字段可空」的半吊子状态。
- 30 秒地板与 `maxFires` / `expiresAt` 照旧成立：事件 loop 继承 `MIN_FIRE_GAP_MS`（src/tasks/loop/loop-tasks.ts:399），外面刷得再快也不会淹没会话。
- `Task` 联合加第五臂（src/tasks/base/task.ts:373）。id 前缀新开 `ev-`（前缀表在 src/tasks/base/task-sessions.ts:66-69），因为 ADR-0011 要求「id 自带你是什么」，两类不能共用 `lp-`。
- store 版本 5 → 6（src/tasks/base/task-store.ts:46），只需读得懂第五臂；老记录不动。

### 二、共用部分抽 `PromptLedLoop`，不复制

`PromptLoopTask` 与 `EventLoopTask` 共有的 `prompt`、`promptWarning`、`guard`、`consecutiveRefusals`、`lastGuardRefusal`、`droppedIterations`、`iterations` 抽成一个 interface（`PromptLedLoop`），两个子类各自 `extends`。理由：prompt 文件路径（ADR-0024 按 id 派生）、闸评估（ADR-0033 路径闸、ADR-0035 命令闸）、丢发计数三条实现各只能写一份，复制一份早晚分叉。

### 三、创建走独立工具 `pretty_task_loop_create_event`

不把 `trigger` 塞进 `pretty_task_loop_create` 的参数：三种形状摊在一个参数包上，判别规则与报错文案会各写一遍，而工具文字预算本来就在边缘。独立工具的参数只有 `prompt`、`trigger`、`source`、`key`、`guard`、`maxFires`、`expiresIn`，一句话能说完。

### 四、武装与卸装各开一个工具

`pretty_task_loop_arm` 与 `pretty_task_loop_disarm` 独立存在，不挂 `pretty_task_loop_update` 的 `action`：挂上去要解释「`arm` 不是新入口、是与 `pause` 同类的状态动作」，还要处理与 `rearm` 只差三个字母的混淆；独立工具的描述一句话讲完，不存在与 `rearm` 的辨认成本。

- `trigger` 只声明订阅，不等于监听。没有武装的 event loop 没有 `nextFireAt`，pump 不会让它到期。`arm` 幂等。
- 监听状态不进 loop 记录：一张「会话 × source」的 watch 表，同一会话同一 source 最多一个 watch，由该会话里所有订阅它的 loop 共享。记在 loop 上会在同一 source 两个 loop 时出现「两个各自记着武装、只有一个租约」的矛盾，还会给同一目录建第二个 watcher。
- `disarm` 引用计数，最后一个订阅者退出才真正 `stop()`。
- 租约 `$PI_CODING_AGENT_DIR/pretty-task/sources/<source-id>.lease` 存 `{sessionId, pid, heartbeatAt}`：已有持有者且 pid 活着、心跳不超过 90 秒则拒绝并点名持有者；pid 不在或心跳超 90 秒算陈旧可接管并通知。续租挂在已有的 pump 定时器上（src/index.ts:675 的 `setInterval`），心跳 30 秒，不新增定时器。`disarm`、`session_shutdown`、删除 loop 时释放。
- 同一个 `sessionId` 回来（重启或 resume）时恢复监听；但启动前已在目录里的信号文件一律当积压跳过，通知「跳过 N 条」。恢复的是监听，不是欠下的事件。

### 五、信号命中到 fire

先落盘 `lastSignalKey`，再算 `nextFireAt = max(now, (lastFireAt ?? 0) + MIN_FIRE_GAP_MS)`，最后 `pump(now)`。顺序反了，崩溃窗口里的事件会被重放。信号在上一发还忙时到达：记 `missedFires` 与 `skipped`，不排队。`key` 等于 `lastSignalKey` 的重复信号直接丢弃。

### 六、工具文字预算按实测抬，不靠删旧句

三个新工具的描述与参数是真实语义，不是冗余。落地时先跑 `node scripts/tool-text.mjs` 拿实测总数，再把 `PROMPT_TEXT_LIMIT`（test/unit/tool-text.test.ts:31）升到实测值，并在测试注释里写明这次为什么抬：能力从 11 个工具涨到 14 个，增量是三个新工具自己的文字，不是既有描述的膨胀。既有描述的「加一句删一句」规则不变。

### 七、失败隔离沿用 ADR-0031

`import()` 失败只禁用那一个文件；`watch()` 抛错或返回永不结束的 promise 被包住，不传导到 pump；`stop()` 不无限期 await；取租约失败只影响那一条 source。

## Considered Options

- **`PromptLoopTask` 上的可选字段（第一版，被否）。** 把基类级的「档期来源」维度塞进一个子类；`schedule` 要么编假值要么放宽成可选。
- **事件只是提前档期、`schedule` 永远必填（第二版，被否）。** 纯事件 loop 得编一个 cron 才能存在，需求被迁就。
- **第三子类（选）。** `schedule` 从类型剥掉，每一支的不变量都完整。
- **把 prompt / guard 字段复制给 `EventLoopTask`（被否）。** 两条实现各自漂移。
- **每个会话各自接、靠 `key` 去重（被否）。** `key` 只在一个 loop 的记录内生效，跨会话没有共享台账。
- **`trigger` 塞进 `pretty_task_loop_create` 靠键判别（被否）。** 三种形状一个参数包，判别与报错文案各写一遍。
- **`arm` / `disarm` 挂 `loop_update` 的 `action`（被否）。** 与 `rearm` 只差三个字母，认错成本高于一个新工具的描述。
- **删等量旧文字把三个新工具压进 15,700（被否）。** 上一轮已经删到只剩 3 字符余量；再删删的是真实语义。
- **让 source 自己声明要不要独占（暂缓，2026-12-03 决定不做）。** `TriggerSource` 加可选 `exclusive?: boolean`、默认 `true`，只读源（目录监听）写 `false`，同一只读 source 就能被多个会话同时 watch——成本几乎为零，ADR-0031 的冻结契约也允许加可选成员。暂缓的理由是先落代码：现在一条 source 都还没实现，先留位再谈多播，是为想象的需求写代码。真出现「两个会话都要听同一条只读源」的用例时，连同机器级事件总线与每会话游标一起开新 ADR。

## 后果

- `kind === "prompt-loop"` 共 26 处、跨 10 个文件（`loop-tasks.ts` 8、`tools.ts` 5、`format.ts` 4、`task-store.ts` 2、面板另外 5 个文件各 1），逐处判：迭代记录、面板行、prompt 文件、闸这类该改成两支都认；cmd-loop 专属的不动。
- 工具数 11 → 14；`USAGE_SPEC` 要补分块，`before_agent_start` 注入的那一节同样受预算约束。
- 面板加第三档行与 Armed 行（武装于哪个会话、租约持有者、跳过积压数），`f` 过滤环多一档；截图重拍。
- README 循环小节补 event loop 与武装示例，工具表加三行；`.llm-wiki` 文档索引页登记本 ADR，并注明它修正了 ADR-0031「发现即听」的部分。

## 手动动作

- 先改 `src/tasks/base/task.ts`：抽 `PromptLedLoop`，加 `EventLoopTask`，扩 `Task` 联合。
- `src/tasks/base/task-sessions.ts:66-69` 加 `ev-` 前缀；`src/tasks/base/task-store.ts` 版本 5 → 6。
- `src/tasks/loop/guard.ts` 与 `loop-tasks.ts` 的 prompt 分支改成认两支；watch 表、`arm` / `disarm`、租约落在新文件里，不塞进 `loop-tasks.ts` 已有的方法。
- 三个新工具注册在 `src/tasks/loop/tools.ts`；`USAGE_SPEC` 与仓库 `AGENTS.md` 的副本同步。
- 测试：event loop 创建、未武装不 fire、arm 后信号 fire、disarm 引用计数、陈旧租约接管、启动前积压跳过、两会话争用被拒、30 秒地板对事件 loop 生效。
- 跑 `node scripts/tool-text.mjs` 拿实测，把 `PROMPT_TEXT_LIMIT` 升到实测值并写明理由。
- 最后 `npm run check` / `npm run lint` / `npm run test` / `npm run verify`，版本按能力升 minor。
