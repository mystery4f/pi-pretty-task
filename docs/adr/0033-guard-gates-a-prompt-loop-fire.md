# 0033 — prompt loop 的可选守卫：fire 前查一个路径

## 状态

已接受（2026-12-02）

## 背景

每一次 prompt loop 的 fire 都是一整次模型调用。一个大部分时间无事可做的 loop（夜里看守一份待办、盯一个队列目录、等一个 CI 标记文件）因此是纯烧 token 的：它按时醒来，读一圈，什么也没发现，再睡。

命令 loop 早有一条便宜的闸：`notifyExitCodes` 加闩（ADR-0018），退出码没命中就只记一发、不退避、不唤醒。可它说不出话；prompt loop 能说话却没有闸。这一个缺口就是本 ADR 要补的。

票面把两个决定留给人：闸取什么形状，被闸拒绝的一发算不算 fire。答案在下面「决策」里，理由跟在每一条后面。

## 决策

**一、闸是 prompt loop 记录上一个可选字段 `guard: { path }`，不是新工具、不是新 kind。**

`pretty_task_loop_create` 与 `pretty_task_loop_update` 各多一个可选参数 `guard`，挂在既有工具上：新工具要占 `USAGE_SPEC` 那份被 `test/unit/tool-text.test.ts` 卡住的预算，还会在模型的工具清单里多一个选项，而闸只在 fire 时刻起作用，模型调用点仍然是 `loop_create`。

**二、形状只有「路径必须存在」一种，且不存 `type` 字段。**

```json
{ "guard": { "path": ".pi/ready" } }
```

ADR-0018 已经立过这条先例：订阅型由 `notifyExitCodes` 的存在推出，不另存 `trigger`；一个元素集合上的判别字段是用户要手打、代码要校验、而且下一次加形状时还要重定一遍的东西。命令型闸（谁能跑、怎么限时、输出去哪、是否给模型看）是另一个安全问题，另开一票，前提写在本 ADR 末尾。

相对路径在创建时按会话目录 `resolve` 成绝对路径落盘，与命令 loop 的 `cwd` 同一条理由：记录比创建它的那一轮活得更久，面板和下一次 fire 必须对同一个目录达成一致。

**三、闸在 fire 时刻评估，评估点在「记下这一发」之前。**

`pumpOnce` 的 prompt loop 分支里，`fires += 1` 与读提示文件之前先问闸。通过就照今天的路走；拒绝就当场记下拒绝、按表达式推进 `nextFireAt`，然后 `continue`——这一发既不产生 `LoopFire`，也不产生 `Iteration`（Iteration 是「一次 fire 换来的一个 turn」，被拒绝的 fire 没有 turn）。

**四、拒绝不推进 `fires`，另记拒绝连击。**

`fires` 的含义是「这个循环唤醒过模型几次」，被闸挡下的那一次没有唤醒。计进 `fires` 会让 `maxFires` 被空转吃掉：一个 `maxFires: 20` 的夜间 loop 可能一次都没醒就判自己完成。所以拒绝记在自己的字段上：

- `consecutiveRefusals?: number` — 连续被拒绝的次数，下一次通过即清零，与 `consecutiveFailures` 平行。
- `lastGuardRefusal?: { at, reason }` — 最近一次拒绝的时刻与原因，下一次通过即清空，与 `promptWarning` 同一条「读干净了就不再提」的规矩。

档期照常推进（`advanceSchedule`，含 `MIN_FIRE_GAP_MS` 下限），但不进 `noteFailure`：闸关着不是失败，退避在这里没有意义，把等待时间越推越长只会让闸开时更晚被发现。

**五、失败方向是关。**

闸读不出来——文件不存在、权限不够、路径中间夹着一个普通文件（`ENOTDIR`）——一律算拒绝，原因写进 `lastGuardRefusal.reason`。一个因为闸坏掉而照常唤醒的夜间 loop 比不唤醒更糟：那种场景里没人在看。`ENOENT` 是最普通的一种拒绝（标记文件还没写），措辞与真正的读错误区分开，但结论一样。

**六、拒绝永远不唤醒模型。**

唤醒一次「闸拒绝了你」等于把闸取消掉。拒绝只落在记录与面板上：`pretty_task_loop_list` 的块里有 `guard` / `refused` 两行，`/tasks` 的行上有 `⏸ guard` 徽标、详情页有 `Guard`、`Refused`、`Guard reason` 三处，`f` 的过滤环多一档 `guard`（与 ADR-0018 给闩加 `signal` 同一条理由：`running` 是记录的事实，闸关着不是失败，混在 `running` 里看不出来）。

**七、改闸就是重新观察。**

`loop_create` 给命令 loop 传 `guard` 会被拒绝（这一条与 `wakeOnFailure` 给 prompt loop 用同一条规矩）；`loop_update` 的 `guard` 接受 `{ path }` 或字符串 `"off"`，两种都清掉 `consecutiveRefusals` 与 `lastGuardRefusal`——与 `retune` / `rearm` 清闩同理，换了闸还留着旧连击会让「刚改完就显示拒绝了 40 次」。

## Considered Options

- **命令型闸（`{ command, notifyExitCodes }`）先落**：能力更强，等于把 prompt loop 变成一条无人监管的本地 shell 运行器。本 ADR 不预判它，另开一票，前提并列在「手动动作」。
- **把闸做成一个新工具**（`pretty_task_loop_guard` 之类）：闸是一个创建时的选项，不是一次独立调用；新工具还要占 tool-text 预算，且会让「这个 loop 到底有没有闸」散在两处。
- **拒绝记成 `skipped` 的一发（进 `fireHistory`）**：prompt loop 今天没有 `fireHistory`，为了记拒绝而引入一份只为拒绝存在的历史，是把命令 loop 的形状搬到一个不需要它的 kind 上；两个字段够用。
- **拒绝算失败（`noteFailure` / 退避）**：闸关着是设计里的正常状态，退避会把「闸刚打开」的那一刻推到一小时以后。
- **闸过期时间**：没人能给出这个时长的理由，与 ADR-0018 拒绝给闩设过期时间同一条理由。

## 后果

- 一条 prompt loop 的 `fires` 与「到点次数」不再相等；差额就是 `consecutiveRefusals` / `lastGuardRefusal` 讲的账。面板行照旧显示 `Fires`，拒绝在它旁边。
- `LoopFire`、`Iteration`、`WakeDesk` 一行不改：被拒绝的 fire 根本不进队列。
- 命令 loop 完全不受影响：它自己的闸是退出码。
- 一次「闸刚打开」的观察延迟一格档期，与 ADR-0017 的跳过策略同一条代价。

## 手动动作

- **命令型闸的独立票**，落地前必须回答：谁能跑（会话 cwd 还是 loop 的 `cwd`）、单次超时、输出写哪里、拒绝原因是否给模型看、以及它与 `notifyExitCodes` 的关系（同名字段还是另一套）。
- 面板预览图（`docs/preview-loop*.png`）在加 `⏸ guard` 徽标与 `guard` 过滤档之后需要重拍，否则截图与面板不一致。
