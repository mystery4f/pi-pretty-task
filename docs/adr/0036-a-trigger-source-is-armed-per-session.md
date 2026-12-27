# 0036 — 事件驱动的 loop 是第三个 Loop 子类：档期由信号写，监听按会话手动开，一台机器只有一个持有者

## 状态

已接受（2026-12-03）

部分被 [ADR-0056](0056-wake-sources-are-zero-import-factories.md) 取代（2026-12-27）：单机租约与心跳、`lastSignalKey`、`trigger.key` 与忙时跳过取消，改为多会话不设锁加 presence、200 key 去重窗口、忙时挂起合并补发。第三子类、`PromptLedLoop`、三个工具与动作矩阵、30 秒地板、`ev-` 前缀、store 5 → 6 仍有效。

修订记录：同一份票当天被推翻三轮。第一版把外部事件当成 `PromptLoopTask` 上的可选字段（`trigger?`），老板驳回「不能面向需求编程，停下来好好想想设计」。第二版把「事件只是提前档期、`schedule` 永远必填」当定论，被打回后定为「事件到达就是唯一的档期」。第三版落成第三子类，创建与监听各开独立工具——老板逐条答过九问后定稿。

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
  readonly listening: boolean;
  droppedIterations?: number;
  iterations: Iteration[];
}
```

- `schedule` 从类型上剥掉，不是放宽成可选。`fires`、`maxFires`、`expiresAt`、`nextFireAt`、`lastFireAt`、`missedFires`、`consecutiveFailures`、`error` 全部继承：事件 loop 仍然有档期，只是档期由信号写，不由 cron 写。`schedule` 在另外两支上仍然必填，没有一支出现「必填字段可空」的半吊子状态。
- 30 秒地板与 `maxFires` / `expiresAt` 照旧成立：事件 loop 继承 `MIN_FIRE_GAP_MS`（src/tasks/loop/loop-tasks.ts:399），外面刷得再快也不会淹没会话。
- `Task` 联合加第五臂（src/tasks/base/task.ts:373）。id 前缀新开 `ev-`（前缀表在 src/tasks/base/task-sessions.ts:66-69），因为 ADR-0011 要求「id 自带你是什么」，两类不能共用 `lp-`。
- store 版本 5 → 6（src/tasks/base/task-store.ts:46），只需读得懂第五臂；老记录不动。
- `listening` 是记录里唯一一个监听相关字段，且它只记意图：true 表示「这个 loop 希望被听」，进程重启后据此重建 watch。真正的句柄与租约不落进记录——句柄进记录就会出现「两个各自记着在听、只有一个租约」，还会给同一目录建第二个 watcher。创建时为 false，`listen` / `unlisten` 只改这个布尔与 watch 表，两者必须一起改。

### 二、共用部分抽 `PromptLedLoop`，不复制

`PromptLoopTask` 与 `EventLoopTask` 共有的 `prompt`、`promptWarning`、`guard`、`consecutiveRefusals`、`lastGuardRefusal`、`droppedIterations`、`iterations` 抽成一个 interface（`PromptLedLoop`），两个子类各自 `extends`。理由：prompt 文件路径（ADR-0024 按 id 派生）、闸评估（ADR-0033 路径闸、ADR-0035 命令闸）、丢发计数三条实现各只能写一份，复制一份早晚分叉。

### 三、创建走独立工具 `pretty_task_loop_create_event`

不把 `trigger` 塞进 `pretty_task_loop_create` 的参数：三种形状摊在一个参数包上，判别规则与报错文案会各写一遍，而工具文字预算本来就在边缘。独立工具的参数只有 `prompt`、`trigger`、`source`、`key`、`guard`、`maxFires`、`expiresIn`，一句话能说完。

### 四、监听是会话级开关：`loop_listen` / `loop_unlisten`

`arm` 这个词不通（老板原话「arm 是什么」），工具名取动作本身：`pretty_task_loop_listen` 是「开始听」，`pretty_task_loop_unlisten` 是「别听了」。两者独立存在，不挂 `pretty_task_loop_update` 的 `action`——挂上去要解释「它不是新入口」，还要处理与 `rearm` 只差几个字母的认错成本。

四个词一句话分清：`pause` 停档期、`resume` 让原档期继续、`rearm` 只把下一次触发重算到当下、`listen` 才是把 source 的监听真正打开。没有 `listen` 的 event loop 连 `nextFireAt` 都没有，pump 不会让它到期，`pause` / `resume` / `rearm` 对它无从谈起。

**新 loop 订阅一个已经有人在听的 source，必须自己 `listen` 一次。** 监听记录的是「这个 loop 要不要收」，不是「这个 source 有没有人听」。自动加入等于：别人 `listen` 一下，你一个只写了 `trigger` 的 loop 就开始花配额和模型调用。`listen` 幂等保证第二条、第三条只是加入 watch 的订阅者列表，不新建 watcher、不再抢租约。钉住它的测试是 `test/unit/loop-listen.test.ts` 的「keeps a second loop silent until it listens too」：同一会话两个 event loop 订阅同一 source，第一个 `listen` 后投一条信号只唤醒第一个，第二个也 `listen` 后再投才两个都醒；同文件另一条「counts one subscriber per loop」断言同一 loop 连 `listen` 两次后 `unlisten` 一次仍在听。

- `trigger` 只声明订阅，不等于监听。没有 `listen` 的 event loop 没有 `nextFireAt`，pump 不会让它到期。`listen` 幂等。
- 句柄与租约不进 loop 记录：一张「会话 × source」的 watch 表，按 source 分行，每行记一个 watch 句柄与订阅它的 loop id 列表；同一会话同一 source 最多一个 watch，由该会话里所有订阅它的 loop 共享。进记录的只有 `listening` 这个布尔（见第一节）。句柄记在 loop 上会在同一 source 两个 loop 时出现「两个各自记着在听、只有一个租约」的矛盾，还会给同一目录建第二个 watcher。
- `unlisten` 引用计数，最后一个订阅者退出才真正 `stop()`。
- 租约 `$PI_CODING_AGENT_DIR/pretty-task/sources/<source-id>.lease` 存 `{sessionId, pid, heartbeatAt}`：已有持有者且 pid 活着、心跳不超过 90 秒则拒绝并点名持有者；pid 不在或心跳超 90 秒算陈旧可接管并通知。续租挂在已有的 pump 定时器上（src/index.ts:675 的 `setInterval`），心跳 30 秒，不新增定时器。`unlisten`、`session_shutdown`、删除 loop 时释放。
- 同一个 `sessionId` 回来（重启或 resume）时恢复监听；但启动前已在目录里的信号文件一律当积压跳过，通知「跳过 N 条」。恢复的是监听，不是欠下的事件。

**动作 × 子类矩阵。** 「接受」= 参数与返回都成立；「拒绝」= 调用即报错，格子里的英文就是用户看到的那一句；「不收」= 工具能用，但该参数对这一子类报错。

| 工具 | `prompt-loop` | `cmd-loop` | `event-loop` |
|---|---|---|---|
| `pretty_task_loop_create` | 接受（`schedule` + `prompt`） | 接受（`schedule` + `command`） | 拒绝：`A loop that waits for an event is pretty_task_loop_create_event, not a schedule: this tool always takes one.` |
| `pretty_task_loop_create_event` | 拒绝：`pretty_task_loop_create_event always makes a loop that waits for an event; a scheduled prompt loop is pretty_task_loop_create.` | 拒绝：`An event loop wakes the model with a prompt; there is no command form.` | 接受 |
| `pretty_task_loop_list` | 接受 | 接受 | 接受 |
| `pretty_task_loop_update` | 接受 | 接受 | 接受；`schedule` 不收：`An event loop has no schedule to retune: its source decides when it fires.` |
| `pretty_task_loop_listen` | 拒绝：`Only an event loop listens; a scheduled loop fires on its own schedule.` | 同左 | 接受 |
| `pretty_task_loop_unlisten` | 拒绝：同上 | 同左 | 接受 |
| `pretty_task_loop_fire` | 拒绝：`Only a command loop can be fired by hand.` | 接受 | 接受：按当前 prompt 立刻唤醒一次，`lastSignalKey` 不动，下一次真事件照常算 |
| `pretty_task_loop_delete` | 接受 | 接受 | 接受，并释放订阅（引用计数）与租约 |

`fire` 对 event loop 开放的理由：没有它就没法在不动任何文件的情况下验证一句话改对没有；它只花一次模型调用，与 `pause` 之后手动催一发同性质。代价要说清：它不写 `lastSignalKey`，所以「手动跑过」不等于「这条事件处理过」。

`src/tasks/loop/tools.ts` 的五个判别点逐处走向：

- `:208` `describeLoop` 的 `task.kind === "prompt-loop" ? iterationSummary : fireSummary` → 判据改成 `kind === "cmd-loop" ? fireSummary : iterationSummary`，event loop 走 iteration 支。
- `:216` prompt-loop 的详情块（prompt file / prompt warning / guard / refusals）→ 判据改成「有 prompt 的 loop」（两支都进），event loop 额外输出 `source:` 与 `listening:` 两行。
- `:400` `loopDetails` 的 prompt-loop 分支 → 同上两支都认；event loop 的 details 多带 `trigger`。
- `:484` `guarded` 回复里 `task.kind === "prompt-loop" ? task.guard : undefined` → 改成「有 guard 就取」，event loop 的闸回复也报闸文本。
- `:581` `loop_list` 选详情：`kind === "prompt-loop" ? describeIterations : describeFires` → 改成 `kind === "cmd-loop" ? describeFires : describeIterations`。

**面板 25 处**（老板给的清单是 27 处，按行号核到 25 行；`row-filter.ts:46` 与 `:50` 是同一个 `case "guard"` 的两行，算一处）：

| 位置 | 内容 | 判定 |
|---|---|---|
| `format.ts:59` | `exitText` 里 prompt-loop 返回空 | 要改：event loop 也无退出码 |
| `format.ts:143` | `openRetry` 只认 prompt-loop（注释写「Only prompt loops wake a model」） | 要改：两支都唤醒模型 |
| `format.ts:229` | `failureStreak` 认 cmd / prompt | 要改：event loop 同样退避 |
| `format.ts:237` | `signalRaised` 只对 cmd-loop | 不改 |
| `format.ts:246` | `guardWord` 只认 prompt-loop | 要改 |
| `format.ts:455` | kind 徽标 switch 的 `case "prompt-loop"` → `llm` | 新增 `case "event-loop"`，缩写 `evt` |
| `detail.ts:22-23` | 详情分派两支 loop | 新增 `renderEventLoopDetail` |
| `input.ts:181` | 打开 prompt 预览的按键路径 | 要改：event loop 也有 prompt 文件 |
| `input.ts:185` | cmd-loop 的路径 | 不改 |
| `input.ts:307` | `openFire` 只认 cmd-loop | 不改 |
| `input.ts:364` | `openIteration` 只认 prompt-loop | 要改 |
| `input.ts:375` | `scrollCalls` 只认 prompt-loop | 要改 |
| `input.ts:525` | `outputNotice` 的 cmd-loop 分支 | 不改 |
| `list.ts:327` | `fireStrip` 只给 cmd-loop | 不改 |
| `order.ts:36` | `newestFire` 的 prompt-loop 支 | 要改：ev 也取 iterations |
| `order.ts:37` | cmd-loop 支 | 不改 |
| `query.ts:119` | `hiddenWord` 的 prompt 支 | 要改 |
| `query.ts:122` | cmd / process 的 command 支 | 不改 |
| `reader.ts:46` | `readPrompt` 只认 prompt-loop | 要改 |
| `render-iteration.ts:29` | 迭代页门禁 | 要改 |
| `render-loop.ts:29` | loop 详情页门禁 | 要改 |
| `row-filter.ts:23` | `loops` 过滤 = prompt 或 cmd | 要改：加 event |
| `row-filter.ts:46-50` | `guard` 过滤只认 prompt-loop | 要改 |
| 新增 | 列表与详情里的 `Armed` 行 | 新增：只写「听于哪个会话」，pid、心跳、跳过积压数进详情页 |

**三份状态的恢复表。** watch 表在内存、租约在磁盘、`lastSignalKey` 在 store，三条路径各自不同。

| 状态 | 进程重启、同会话回来 | `session_shutdown` | 租约被另一会话接管 |
|---|---|---|---|
| 内存 watch 表 | 丢弃，按 store 里 `listening` 的 loop 重建 | 丢弃（进程结束） | 丢弃该 source 的行，通知，并把它的 loop 标成未在听 |
| `sources/<id>.lease` | 保留并接管（同 `sessionId` 优先，陈旧才被抢） | 删除（释放） | 被覆盖：新持有者写入自己的 `{sessionId, pid, heartbeatAt}` |
| store `lastSignalKey` | 保留；启动前已在目录的信号跳过并报数 | 保留（已落盘） | 保留——它属于 loop，与谁在听无关 |

**store 5 → 6 的读取兜法。** `src/tasks/base/task-store.ts:397-398` 的原则不变：版本落在 `[1, TASK_FILE_VERSION]` 内就按当前形状解码，只增字段不改语义，所以旧文件照旧打开、下次写入变 6；高于当前版本的文档无法猜，直接拒绝。

| 情况 | 兜法 |
|---|---|
| 版本 5 的文件 | 正常读入：里面没有 event loop，`trigger` / `listening` / `lastSignalKey` 都不会出现 |
| `lastSignalKey` 缺失 | 当从未收过事件，第一条信号正常触发 |
| `listening` 缺失 | 当真：不自动恢复监听，回到进程重启那条路径 |
| `consecutiveRefusals` / `lastGuardRefusal` 缺失 | 已有可选字段，0 / `undefined` |
| `fires` / `missedFires` 缺失 | 已有默认 0 |
| 形状损坏（手工编辑） | 解码失败按坏记录丢弃、回退 `.prev`，这是既有行为 |

### 五、信号命中到 fire

先落盘 `lastSignalKey`，再算 `nextFireAt = max(now, (lastFireAt ?? 0) + MIN_FIRE_GAP_MS)`，最后 `pump(now)`。顺序反了，崩溃窗口里的事件会被重放。信号在上一发还忙时到达：记 `missedFires` 与 `skipped`，不排队。`key` 等于 `lastSignalKey` 的重复信号直接丢弃。

### 六、工具文字预算按实测抬，不靠删旧句

三个新工具的描述与参数是真实语义，不是冗余。先写草稿再量，2026-12-03 实测：现有 11 个工具 TOTAL 13,158、注入 spec 2,539、第一次调用前 15,697；三份草稿按同一算术（`description.length + JSON.stringify(parameters).length`）加总为 `create_event` 1,344、`listen` 268、`unlisten` 266，加 spec 增量 401，合计 17,976。`PROMPT_TEXT_LIMIT`（test/unit/tool-text.test.ts:31）因此从 15,700 抬到 18,000，测试注释写明理由：工具从 11 个涨到 14 个，增量是三个新工具自己的文字，不是既有描述的膨胀。既有描述的「加一句删一句」规则不变。草稿未落地时 `scripts/tool-text.mjs` 量不到它们，量法是一次性脚本按同一算术加总，脚本放 `.tmp/`、不提交。

### 七、失败隔离沿用 ADR-0031

`import()` 失败只禁用那一个文件；`watch()` 抛错或返回永不结束的 promise 被包住，不传导到 pump；`stop()` 不无限期 await；取租约失败只影响那一条 source。

## Considered Options

- **`PromptLoopTask` 上的可选字段（第一版，被否）。** 把基类级的「档期来源」维度塞进一个子类；`schedule` 要么编假值要么放宽成可选。
- **事件只是提前档期、`schedule` 永远必填（第二版，被否）。** 纯事件 loop 得编一个 cron 才能存在，需求被迁就。
- **第三子类（选）。** `schedule` 从类型剥掉，每一支的不变量都完整。
- **把 prompt / guard 字段复制给 `EventLoopTask`（被否）。** 两条实现各自漂移。
- **每个会话各自接、靠 `key` 去重（被否）。** `key` 只在一个 loop 的记录内生效，跨会话没有共享台账。
- **`trigger` 塞进 `pretty_task_loop_create` 靠键判别（被否）。** 三种形状一个参数包，判别与报错文案各写一遍。
- **当时叫 `arm` / `disarm` 的两个工具挂进 `loop_update` 的 `action`（被否）。** 与 `rearm` 只差三个字母，认错成本高于一个新工具的描述；`arm` 这个词本身也不通（老板问「arm 是什么」），已改成 `listen` / `unlisten`。
- **删等量旧文字把三个新工具压进 15,700（被否）。** 上一轮已经删到只剩 3 字符余量；再删删的是真实语义。
- **让 source 自己声明要不要独占（暂缓，2026-12-03 决定不做）。** `TriggerSource` 加可选 `exclusive?: boolean`、默认 `true`，只读源（目录监听）写 `false`，同一只读 source 就能被多个会话同时 watch——成本几乎为零，ADR-0031 的冻结契约也允许加可选成员。暂缓的理由是先落代码：现在一条 source 都还没实现，先留位再谈多播，是为想象的需求写代码。真出现「两个会话都要听同一条只读源」的用例时，连同机器级事件总线与每会话游标一起开新 ADR。

## 后果

- `kind === "prompt-loop"` 共 26 处、跨 10 个文件（`loop-tasks.ts` 8、`tools.ts` 5、`format.ts` 4、`task-store.ts` 2、面板另外 5 个文件各 1），逐处判：迭代记录、面板行、prompt 文件、闸这类该改成两支都认；cmd-loop 专属的不动。
- 工具数 11 → 14；`USAGE_SPEC` 要补分块，`before_agent_start` 注入的那一节同样受预算约束。
- 面板加第三档行与 Listening 行（听于哪个会话、租约持有者、跳过积压数），`f` 过滤环多一档；截图重拍。
- README 循环小节补 event loop 与 listen 示例，工具表加三行；`.llm-wiki` 文档索引页登记本 ADR，并注明它修正了 ADR-0031「发现即听」的部分。

## 手动动作

- 先改 `src/tasks/base/task.ts`：抽 `PromptLedLoop`，加 `EventLoopTask`，扩 `Task` 联合。
- `src/tasks/base/task-sessions.ts:66-69` 加 `ev-` 前缀；`src/tasks/base/task-store.ts` 版本 5 → 6。
- `src/tasks/loop/guard.ts` 与 `loop-tasks.ts` 的 prompt 分支改成认两支；watch 表、`listen` / `unlisten`、租约落在新文件里，不塞进 `loop-tasks.ts` 已有的方法。
- 三个新工具注册在 `src/tasks/loop/tools.ts`；`USAGE_SPEC` 与仓库 `AGENTS.md` 的副本同步。
- 测试：event loop 创建、未 listen 不 fire、listen 后信号 fire、unlisten 引用计数、第二个 loop 不 listen 就不醒、陈旧租约接管、启动前积压跳过、两会话争用被拒、30 秒地板对事件 loop 生效。
- 跑 `node scripts/tool-text.mjs` 拿实测，把 `PROMPT_TEXT_LIMIT` 升到实测值并写明理由。
- 最后 `npm run check` / `npm run lint` / `npm run test` / `npm run verify`，版本按能力升 minor。
