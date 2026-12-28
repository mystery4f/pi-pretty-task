# 0064 — 机器级唤醒源事件总线：每实例一个 watch、每会话独立订阅与游标

## 状态

已接受（2026-12-28）

实现 #105（从 #89 拆出），落定机器级唤醒源事件总线的设计；本票只写 ADR，源码与测试清单留给批准后的实现票。部分修订 ADR-0056（总线模式下 `ctx.state` 按机器实例落盘、watch 由总线持有、订阅与游标跨会话），并改变 ADR-0062 的独占提示在开启总线时的行为（非阻塞提示变为总线上的认领与拒绝；关闭总线时仍是提示）。沿用 ADR-0057 的 `.ts` 工作区与信任表、ADR-0058 的载荷与详情规则、ADR-0060 的 AbortSignal、ADR-0059 的按参数分实例、ADR-0063 的事件历史只供检查；`/pretty-task-test-source`（ADR-0061）保持隔离，不经过总线。不新增模型工具、不改 `USAGE_SPEC` 与工具文字预算，不新增环境变量。

## 背景

ADR-0056 决定多会话各听各的、不设锁：每个 pi 会话各自加载源并调用 `watch()`，各自维护 `ctx.state` 游标与 loop 记录。共享源（邮件、PR、轮询接口）在同一台机器上被多个会话同时听时，会重复建连接、重复轮询、重复消耗 API 配额；独占源（绑定固定本地端口、外部单连接限制、设备或文件锁，ADR-0062 的 `exclusive`）更会真的互相踩。ADR-0062 只能把 `exclusive` 做成非阻塞提示，因为 per-session 模型下没有权威的中央协调点，无法阻止第二个会话监听。

把 watch 收敛到机器级总线后，一个源实例只 `watch()` 一次，事件扇出给订阅的会话；每个会话仍按自己的 loop 记录、自己的 200-key 去重环、自己的挂起队列决定要不要唤醒。总线同时成为独占声明的唯一裁决点。要守住的边界：共享源不设监听锁，多会话仍可自由 listen/unlisten；同一事件到达每个监听会话（的每个 loop）一次；不同项目的项目级源不能经总线串流；关闭总线时行为与今天逐字一致。

## 决策

### 术语与总原则

- **Wake bus（唤醒总线）**：每个 `agentDir` 一个按需启动的后台 Node 进程，持有本机所有经总线监听的源实例的 watch；各 pi 会话是客户端。
- **Source instance（总线实例）**：身份为 `(layer, projectRoot 仅项目级, canonical file 路径, sourceId, canonical params)`；无参数与带参数的区分沿用 ADR-0059。一个实例在总线上至多一个 watch。
- **Session cursor（会话游标）**：每个会话在每个实例事件流里的位置 `{ epoch, seq }`，落盘在会话自己的目录。它和源自己的 `ctx.state` 游标、loop 的 200-key 去重环是三样东西，互不替代。
- 总线只搬运 `LoadedWakeSource` 出口处已规范化的 `WakeEvent`；不写 loop 记录、不碰任务 store、不做按 key 去重、不决定唤醒。
- 线路投递是至少一次（重连可能重放），但 loop 的 200-key 环吸收重复，**同一事件在每个监听 loop 上仍然只生效一次**；总线不做跨会话抑制，A 会话去重不影响 B 会话。

### 总线进程：归属、启动、空闲退出

- 归属：每个 `agentDir`（realpath）每个协议主版本一个总线实例，不归属任何 pi 会话或项目；单用户本地进程。端点名带协议主版本（POSIX `bus-v1.sock`；Windows 命名管道后缀 `.v1`），升级插件时新旧总线可短暂并存，旧会话留在旧总线直到退出，与今天不同插件版本会话各自 watch 相同，不新增回归。
- 启动：首个需要总线订阅或查询的会话按需拉起：`spawn(process.execPath, [busEntry, "--agent-dir", agentDir, "--protocol", "1"], { detached: true, stdio: "ignore" })` 后 `unref()`。配置走 argv，不新增环境变量。拉起后客户端在 `WAKE_BUS_START_TIMEOUT_MS = 5_000` 内重试连接。
- 单实例：总线先绑定端点，成功后才原子写 `<agentDir>/pretty-task/bus/bus-v1.json`（`{ pid, protocol, startedAt, nonce, endpoint }`）；绑定冲突的后来者直接退出。客户端连接失败且元数据里的 pid 已死（`process.kill(pid, 0)` 判）时清掉陈旧 socket；pid 存活就不抢端点。POSIX socket 路径优先 `<agentDir>/pretty-task/bus/bus-v1.sock`，目录 0700、socket 0600；路径超过 100 字节时退到 `os.tmpdir()/pi-pretty-task-<uid>/<sha256(agentDir) 前 12 位>.sock`（目录 0700）。Windows 用 `\\.\pipe\pi-pretty-task-<sha256(agentDir) 前 16 位>.v1`。只开本机 IPC，不开 TCP 端口。
- 冷启动：总线启动时不扫描目录、不主动 watch 任何源；源与会话在首次 `subscribe` 时报告描述并触发实例加载。
- 订阅引用计数：实例 watch 由订阅数维持，最后一个订阅者离开就停 watch（abort signal → 源幂等 `stop()` → flush 总线状态）。槽里零订阅就没有活动 watch。
- 空闲退出：最后一个客户端连接关闭后启动 `WAKE_BUS_IDLE_EXIT_MS = 30_000` 计时，到点关闭端点、删元数据并退出；期间有新连接取消计时。会话有活跃总线订阅时保持连接；纯查询（面板读状态、`fetchDetail`）可以另开短连接用完即关。
- 会话退出/崩溃：连接关闭等于该会话全部取消订阅：释放独占认领、停掉零订阅实例的 watch。presence 仍由会话自己写删，死 pid 由既有探针清理，形状不变。

### 崩溃、重启与重连

- 客户端在 socket 关闭/错误后按退避重连（`WAKE_BUS_RECONNECT_MIN_MS = 200` 起，封顶 `WAKE_BUS_RECONNECT_MAX_MS = 5_000`）；端点连不上就重新拉起总线（进程内单飞）。重连成功后重发 `hello`，并把仍有监听意图的实例按已存会话游标重新 `subscribe`。
- 总线崩溃后新总线从空 watch 表开始，每个实例重新 `watch()` 并得到新的 `epoch`；总线侧 `ctx.state` 已原子落盘，源按自己的游标续跑（冷启动基线或补拉由源决定）。崩溃窗口里已 emit 未送达的事件会丢；源重启后若从自己游标重发，loop 的 200-key 环挡住重复 key。
- 总线重启后 `epoch` 变化，旧会话游标作废，按基线处理，不假装连续。
- 客户端连续 `WAKE_BUS_FALLBACK_AFTER_MS = 30_000` 连不上总线时：共享源退化为本会话本地 watch 一次并记一条 warning，之后不自动切回，等下一次 `/reload`、`session_start` 或重新 listen；独占源不退化，保持可读的监听错误（见配置与降级节）。
- 总线进程活着但不回 `pong`：客户端每 10 秒 `ping`，连续 3 次无应答就关闭连接走重连；不对旧总线进程发信号、不抢占端点，旧总线自己空闲退出或被下次启动按死 pid 清理。这是有界等待，不做进程级守护。

### IPC 与协议

- 传输：Node `net`，POSIX Unix domain socket、Windows 命名管道；NDJSON（每行一个 JSON 对象，UTF-8），单帧上限 `WAKE_BUS_MAX_FRAME_BYTES = 65_536`。坏 JSON、超限帧、非法必需字段：回 `error` 并关闭那条连接，总线不崩。
- 信封 `{ v: 1, type, id?, ... }`；带 `id` 的请求必有对应响应；服务端主动推送 `event`、`status`。
- 消息：
  - `hello { protocol, sessionId, pid, projectDir }` → `welcome { protocol, busId, pid }`；协议不符回 `error` 并关闭。`projectDir` 经 realpath 后绑定到本连接，作为项目级请求的作用域。
  - `subscribe { id, instance, cursor? }` → `subscribed { id, subscriptionId, epoch, headSeq, baseline }` 或 `error { id, code, message, ... }`。`instance` 是 `{ layer, projectRoot?, file?, sourceId, params? }`，`params` 为规范 JSON（上限沿用 ADR-0059 的 4096 字节）。
  - `unsubscribe { id, subscriptionId }` → `ok`。
  - `reload { id, instance }` → `ok { epoch }` 或 `error`。
  - `fetchDetail { id, instance, key }` → `detail { id, text, truncated }` 或 `error`。
  - `reportOutcome { instanceKey, sourceId, key, at, loopId, outcome }`（无响应，写事件历史，见历史节）。
  - `status { id }` → `status { id, instances: [...] }`：订阅数、`epoch`、`headSeq`、`exclusive` 与认领者、最近事件时间、最近错误。
  - `ping { id }` → `pong { id }`。
- 服务端推送：
  - `event { subscriptionId, seq, sourceId, instanceKey, event }`，`event` 为规范化 `{ key, at, payload?, payloadTruncated? }`；`seq` 是实例当前 watch 内的递增序号。
  - `status { subscriptionId?, instanceKey, kind, message }`：`watch-failed`、`source-stopped`、`notice`（`ctx.notify`）等。
- 背压：单连接待写字节超过 `WAKE_BUS_MAX_PENDING_WRITE_BYTES = 1_048_576` 时总线关闭那条连接，不影响其他会话与 watch；客户端靠会话游标和重放环重连，覆盖不到游标就基线。
- 载荷与 key 清洗沿用 ADR-0056 / ADR-0058：总线只发送 `LoadedWakeSource` 出口的规范值，不发送未清洗原文。

### 源实例身份、加载与信任边界

- 实例身份是 `(layer, projectRoot?, canonical file?, sourceId, canonical params?)`；文件内容 hash 不参与身份：同一路径、同 id、同参数的源文件改版仍是同一实例，`reload` 原地换实现、保留订阅者、沿用同一 `ctx.state`（与 ADR-0056/0057 的 reload 保留游标、失败保留旧源一致）。不同项目根或不同文件路径的同 id 源天然是不同实例，不会合并。`instanceKey` 是上述元组规范 JSON 的 sha256 十六进制，协议与游标文件只用它当不透明键。
- 会话仍是发现与快照的发起者：`loadWakeSources` 照旧扫描用户级/项目级目录、补工作区配置与安装依赖、产出 snapshot；订阅时把解析到的源描述发给总线。总线不信任客户端，自己重新做边界检查：
  - 用户级：文件必须是 `<agentDir>/pretty-task/sources/` 下的直接 `.ts` 子文件，realpath 对账，symlink 逃出目录不认。
  - 项目级：`descriptor.projectRoot` 必须等于连接 `hello` 声明的 `projectDir`；文件必须是 `<projectRoot>/.pi/pretty-task/sources/` 下直接 `.ts` 子文件，realpath 对账；总线重读 `<agentDir>/pretty-task/source-trust.json`，要求当前文件字节的 sha256 命中信任表。不满足分别回 `cross-project`、`source-trust`、`invalid-request`，不 import。
  - 内置源（将来）：只按内置注册表 id 解析，不接受路径。
  - 总线自己读文件、校验 `apiVersion` 与 `checkSourceShape`、用 cache-busting URL import、调用工厂；工厂阶段无 I/O 的约定不变。
- 跨项目隔离：项目级源只接受同一 `projectRoot` 的连接订阅、取详情、重载；其他项目会话无论 id、路径还是参数相同都被拒绝。用户级源本来就是每个会话都会加载的 `<agentDir>` 下同一文件，允许不同项目会话共享一个 watch。信任边界防的是项目间误串与错误执行，不是本机同 OS 用户恶意进程（同用户进程能连同一 socket）。
- 凭据与环境：总线由首个拉起它的会话 spawn，继承那份环境；其他会话不同的环境变量不会进入总线，所以源凭据按既有约定放 `ctx.dir`（源文件旁）或用户级登录环境。`params` 仍非机密（ADR-0059）；总线不把客户端环境变量透传进协议。
- 上下文差异：`ctx.dir` 仍是源文件所在目录；`ctx.poll`、`ctx.log`、`ctx.notify` 绑定实例生命周期。`ctx.log` 写 `<agentDir>/pretty-task/bus/bus.log`；`ctx.notify` 记日志并作为 `status` 广播给该实例所有订阅会话（每个会话显示一次）。源不得依赖 `process.cwd()` 等于会话工作目录——总线是单进程托管多源、工作目录固定为总线目录，需要路径用 `ctx.dir` / `ctx.params`。
- `ctx.state` 改为总线侧、按实例作用域隔离：`<agentDir>/pretty-task/bus/state/user/<safeSegment(sourceId)>[.<sha256(canonicalParams)>].json` 与 `<agentDir>/pretty-task/bus/state/project-<sha256(projectRoot) 前 16 位>/<safeSegment(sourceId)>[.<sha256(canonicalParams)>].json`；无参数不拼哈希后缀。沿用 `SourceStateStore`：原子写、`.prev` 回退、损坏读作 `undefined`。旧会话目录 `.pi/tasks/<session>/sources/` 里的状态文件不迁移也不删除，切回本地模式仍可用。
- `fetchDetail`：总线模式下经总线取（只读；实例没在 watch 时总线临时调一次工厂拿对象，不启动 watch、不写 presence、不认领）。授权规则同订阅的边界检查（项目层必须同项目且当前文件信任；用户层任意会话）。本地模式沿用现有会话句柄；`/pretty-task-test-source --listen` 不经过总线、不建订阅、不占认领。

### 每会话订阅、游标与去重

- 会话侧 watch 表从「`LoadedWakeSource` 句柄」扩为「watch 后端」：本地模式调 `LoadedWakeSource.start`；总线模式对实例 `subscribe`，收到 `event` 后走现有 `enqueue → dispatch → handleEvent`。loop 的 200-key 环、`pendingWakeKeys / pendingWakeCount`、30 秒地板、payload 合并、唤醒文本全部不变。
- 订阅按「会话 × 实例」一份，loop 级引用计数照旧：同会话第一个 listen 触发订阅，后续 loop 只加入订阅者集合；最后一个 unlisten 才 `unsubscribe`。presence 仍由会话写删，形状不变。
- 会话游标文件：`<cwd>/.pi/tasks/<sessionId>/sources/bus-cursors.json`，形状 `{ version: 1, cursors: { [instanceKey]: { epoch, seq } } }`；原子写，损坏读作无游标。`epoch` 是某实例某次 watch 启动的唯一标识（总线 `busId` 加实例重启随机串）。
- 订阅时带游标：
  - `epoch` 相同且重放环覆盖 `seq + 1` 起的事件 → 先按序回放环里的 `seq > cursor.seq`，再为后续实时事件续推；响应 `baseline: false`、`headSeq` 为当前头。
  - `epoch` 不同、无游标，或游标早于环里最老事件 → 响应 `baseline: true` 与当前 `headSeq`；会话把游标设到 `headSeq`、不回放（带旧游标时记一条日志）。新会话首次订阅天然无游标 → 基线，符合「冷启动只记基线、不重放旧事件」。
- 游标推进时机：该事件在本会话的所有监听 loop 处理完（loop 记录已写挂起或唤醒）后，才把 `seq` 合并写进游标文件。顺序固定为先记录后游标：崩溃在中间只造成重放，重放 key 被 200-key 环挡住，不二次唤醒；反过来会丢事件。总线不持久化每会话订阅状态、不要求 ack；重连只靠会话游标加实例重放环。
- 重放环：每实例内存保留最近 `WAKE_BUS_REPLAY_LIMIT = 200` 条事件（含规范化 payload；单实例总量超过 1 MiB 时淘汰最老），只用于同一 `epoch` 重连回放，不落盘、不跨总线重启。上限与 loop 的 200-key 环对齐：游标落后不超过 200 条时，回放的 key 都还在环的覆盖窗口里。
- 去重隔离：总线不做 key 去重、不跨会话抑制；同一事件扇出给每个订阅会话，各会话的每个监听 loop 各用自己的 200-key 环判一次。同一会话多个 loop 共享一次订阅（一次 watch），但各自独立去重（现有 dispatch 按 loopId 逐个 `handleEvent`）。

### 独占源：总线上的认领与拒绝

- `wakeBus.enabled` 打开且经总线时，`exclusive: true` 的源实例不向多会话扇出：总线只接受第一个订阅会话作为认领者（claim），watch 只为它运行；其他会话 `subscribe` 回 `exclusive-claimed` 并带持有者 `{ sessionId, pid? }`。
- 会话侧表现：`pretty_task_loop_listen` 返回教学错误，说明持有者短 session id（`@` 前 6 位）与下一步（等对方停掉或换非独占源）；该 loop 保持 `listening: false`、不写 presence、不建订阅。自动恢复（`attach`）遇到拒绝同样只记 `lastError` 并保留监听意图，等下次 reload 或重启重试（同 ADR-0059 恢复失败语义）。
- 认领生命周期跟连接存活，不设租约、心跳或超时：最后一个监听 loop 的 `unlisten`、loop 结束/删除、连接断开（会话退出、崩溃、`/reload`）都会释放认领并停 watch；同会话多个 loop 听同一独占源共享该认领。总线重启后认领清空，下一个订阅者重新认领。
- 这明确改变 ADR-0062 的「提示但允许继续听」：只在 `wakeBus.enabled` 打开且经总线时变为拒绝；`wakeBus.enabled` 关闭时仍是 ADR-0062 的非阻塞提示（warning 加 `Notice:`，仍允许听）。混合模式（一边开总线、一边关总线）之间无法强制，仍靠 presence 提示；独占保证只在双方都走总线时成立。
- 共享源没有监听锁：任意多会话可同时 listen，无租约、无心跳；总线上唯一的单例是每个实例的一个 watch，这不是对监听的锁。

### 事件历史、200-key 环与重放环

- 200-key 环：位置、大小 200、语义完全不变，仍在每条 event-loop 记录里按 loop 落盘，只由会话侧判定；总线不读不写。
- 总线重放环：只存在内存里，按实例保留最近 200 条带 `seq` 的事件用于同 `epoch` 重连；不参与去重、不参与唤醒、不落盘、不进事件历史。
- 事件历史（ADR-0063）：仍只供查看，不参与投递、去重或回放。本地模式照旧由会话写旁路文件（无锁、后写覆盖先写的边界照旧）。总线模式改为总线做该源历史的唯一写者：会话处理完一个事件后经 `reportOutcome` 上报每个 loop 的结局（`woke` / `merged` / `deduped` / `pending` / `dropped`），总线按 `(key, loopId)` 合并进同一条 entry（沿用 500 条滚动、`pending → woke/merged` 更新、绝不写 payload）；`invalid` 与无订阅时的丢弃由总线直接记。这样多会话不会互相覆盖同一条事件记录。
- 只读接口（面板源详情、event-loop 详情的 History、`pretty_task_loop_list` 的 `history:` 块）由会话读同一份旁路文件，行为不变；总线模式未启用或退化本地时仍按本地模式写。

### 配置、开关与降级

- 配置只进 `pretty-task.json` 的 `"settings".wakeBus` 对象：`{ "enabled": boolean }`，默认 `false`（第一版 opt-in，不新增环境变量，十个 `PI_PRETTY_TASK_*` 仍冻结）。设置页新增分组与行；保存后新监听与下一次 `/reload` 生效，正在运行的 watch 不热切换（切换靠重新 attach 或 reload，避免同一实例双 watch）。`enabled=false` 时全部行为逐字保持今天。
- 开启后每个源选后端：
  - 共享源（未声明 `exclusive: true`）：优先总线；`WAKE_BUS_START_TIMEOUT_MS` 内总线不可用则退化为本会话本地 watch 一次并记 warning；运行中总线断开按重连节处理，连续 30 秒失败才退化，退化后不自动切回。退化期间 `ctx.state` 用会话本地旧路径。
  - 独占源：必须走总线；总线不可用时不退化，直接给可读的监听错误（fail closed，避免两会话各自本地 watch 抢资源）。
- reload：会话照常 `/pretty-task-reload-sources` 发现与校验；新快照对活动实例发 `reload`。总线重读校验通过则原地换新 watch（保留订阅者与 `ctx.state`，换 watch 用新 `epoch`，已收事件不重放）；新文件未信任、加载失败或形状不过则保留旧 watch并返回错误，与 ADR-0056「新源坏了旧源继续跑」一致。其他未 reload 的会话直接受益于新版本，事件形状受契约约束。
- 面板：总线开启且源经总线时，来源区行保留现有字段并追加 `· bus`（共享源带订阅会话数如 `· bus 2`），独占源显示认领者（`· exclusive @abc123` 或 `· exclusive free`）；`wakeSources` 经 `status` 读总线实例状态，总线不可用退回本地展示。默认关闭时面板输出不变；若设置页新增设置行或预览夹具启用总线，重新生成 `docs/preview-frames.txt` 与截图。
- 工具文字：工具数量、参数、`USAGE_SPEC` 与 `PROMPT_TEXT_LIMIT` 均不变；只有 `pretty_task_loop_listen` 的运行时错误文案与面板新行。
- `/pretty-task-test-source` 保持 ADR-0061 的隔离本地试跑：不订阅总线、不写 presence、不占认领；只读展示可能读到总线状态行，但试跑本体不变。

### 兼容性与上线

- 分阶段：本 ADR 先定设计与测试清单；实现第一版把总线放在 `wakeBus.enabled` 开关后（默认关）。测试与实测稳定后再另开小 ADR 或修订本文改默认值，不在实现票里悄悄默认开启。
- `WAKE_SOURCE_API_VERSION` 保持 1，契约不加必填字段，旧源零改动；但开启总线后有三处语义变化必须写进文档与随包技能：`ctx.state` 是机器实例级共享游标（不再每会话一份）；`process.cwd()` 不再是会话工作目录（用 `ctx.dir`）；`ctx.notify` 广播给所有订阅会话。依赖每会话独立游标或多会话各跑一份 watch 的源应声明 `exclusive: true`，或让用户保持总线关闭。
- 回滚：`wakeBus.enabled=false` 加 `/reload` 即回本地模式；总线无客户端后空闲退出；旧会话游标文件保留不删。
- 非目标：不做跨机器总线或网络暴露，不做自动选主会话，不做持久化事件队列或跨总线重启的至少一次投递，不做按 loop 的流动订阅，不改 loop 记录/store 版本（新增状态只有总线目录与会话游标文件）。

## Considered Options

- **每个 agentDir 一个按需启动、空闲退出的独立总线进程（采纳）**：生命周期不绑任何会话，能跨会话共享、能在会话崩溃后继续服务其余订阅者；连接本身就是存活证明，不需要租约心跳。
- **首个会话当主机、其他会话连它（弃）**：主机会话退出、`/reload`、崩溃都要选主和搬迁 watch，主机进程的项目上下文与信任边界混在一起，升级时旧代码反成全员瓶颈。
- **每个源一个 helper 进程加锁文件（弃）**：进程数随源膨胀、源加载重复，仍要解决锁陈旧与跨会话事件路由；单个总线即可按实例隔离并做崩溃重启。
- **纯文件事件日志加 watcher 租约（弃）**：延迟靠轮询或平台各异的文件监听，watcher 仍绑在某个会话上，独占拒绝与游标回放都难做对。
- **只在单个 pi 进程内共享（弃）**：pi 会话是不同进程/终端，解决不了机器级共享与独占冲突。
- **独占源在总线上单 watch 后扇出给多会话（弃）**：资源层确实不抢端口了，但 `exclusive` 的语义是「同一时刻只让一个会话消费」，扇出会改变源与用户的预期；保留显式认领与拒绝。
- **独占冲突排队等待（弃）**：静默等待不可解释；明确拒绝加持有者信息，让用户决定。
- **给每个会话保留独立源游标和独立 watch（弃）**：就是今天的模型，共享连接与配额无从谈起。
- **继续用锁文件/心跳做总线所有权（弃）**：socket 连接与端点绑定已经给出唯一所有者，连接关闭即死亡，无需陈旧租约。
- **总线默认开启直接替代本地模式（弃）**：`ctx.state` 作用域与 `process.cwd()` 语义会无提示地改变旧源行为；第一版开关默认关，逐步放量。
- **事件历史继续由各会话无锁写（弃）**：总线把同一事件发给 N 个会话后，同一 key 的 entry 会被并发覆盖；改总线唯一写者并用 `reportOutcome` 合并 loop 结局。
- **把事件历史直接当重连重放来源（弃）**：历史仅供检查，没有序号与 epoch、不带 payload、可被用户删除，也没有投递语义；重放环独立放内存。

## 后果

- 多会话共享同一共享源时只有一份连接/轮询；每个会话仍各自 dedupe、挂起、唤醒；共享源无监听锁。
- 新增按需后台 Node 进程、本机 IPC 与会话游标文件；无客户端时 30 秒空闲退出，不留常驻进程。
- 开启总线后独占源变为真实单会话认领（拒绝其他会话监听），关闭时仍是提示；混合模式不能强制。事件历史在总线模式下改由总线唯一写者落盘。
- 总线模式下 `ctx.state` 变成机器实例级共享游标、`process.cwd()` 不等于会话目录、`ctx.notify` 广播；旧源按文档判断是否声明 `exclusive` 或保持总线关闭。
- 实现改动面（批准后）：新增 `src/sources/bus/`（协议与常量、端点/锁/空闲退出、服务端、客户端、实例身份与信任校验、总线侧加载与 `LoadedWakeSource` 复用）；总线入口可被 `process.execPath` 直接执行（发布包走 `dist/sources/bus/`，源码安装缺 `dist` 时由随包 `.mjs` 启动器解析 `.ts`，启动失败按降级节回落）；改 `src/tasks/loop/event-runtime.ts`（watch 后端抽象、会话游标读写、`reportOutcome`、总线状态并入 `wakeSources`）、`src/sources/history.ts` 或新增总线历史写入、`src/config/settings.ts`（`wakeBus` 分组与设置页 schema）、`src/ui/panel/wake-sources.ts` 与面板模型、`src/index.ts`（客户端生命周期与 shutdown）；不改 loop 记录 schema 与 store 版本。
- 文档：`GLOSSARY.md` 新增 **Wake bus**、**Session cursor** 条目并更新 Wake source / Listening / Event loop task；`README.md` 唤醒源与事件 loop 小节、设置说明、`pretty_task_loop_listen` 行为；`docs/configuration.md` 补 `wakeBus.enabled`；`skills/pretty-task-sources/SKILL.md` 写总线模式、`ctx.state` 新作用域、`process.cwd()` 禁用、凭据位置、`exclusive` 认领；ADR-0056 与 ADR-0062 加状态注记指向本文；面板设置页文案变化时重出 `docs/preview-frames.txt` 与截图；本 ADR 已进 `.llm-wiki/wiki/syntheses/pi-pretty-task-文档索引.md`。

### 测试计划（实现时做）

- 协议与边界单测 `test/unit/wake-bus-protocol.test.ts`：帧超限、坏 JSON、缺字段、协议版本不符各得可读错误且总线不崩；`hello` 绑定 `projectDir`；`subscribe`/`unsubscribe`/`reload`/`fetchDetail`/`reportOutcome`/`status`/`ping` 的信封与 `id` 对应。
- 实例与信任单测 `test/unit/wake-bus-instance.test.ts`：实例身份规范化（用户级跨项目共享；项目级同 id 不同项目根不合并；同文件改版保持同一实例）；`ctx.state` 路径按 scope 与 params 哈希隔离、无参数旧后缀；用户级/项目级路径逃逸、symlink 逃逸、未信任或已改 hash 的项目源被拒且不 import；`reload` 保留订阅与状态，坏新源保留旧 watch；参数超限与非法 JSON 被拒。
- 客户端与运行时单测 `test/unit/wake-bus-client.test.ts`、`test/unit/event-runtime-bus.test.ts`（用内存假传输或临时 socket，假时钟）：两会话订阅同实例只起一次 watch；事件各会话各收一份，loop 环独立去重（A 命中不影响 B）；会话游标落盘、重连在 200 条环内回放且重复 key 被环挡住、游标过期或 `epoch` 变化走基线不回放；先写 loop 记录后写游标的顺序；同一会话多 loop 共享订阅各自去重；挂起/合并/30 秒地板/唤醒文本/载荷块与本地模式基线一致；`unlisten` 最后一个停 watch、`unwatch` 停后迟到 emit 丢弃；`shutdown`/崩溃断连清理订阅与 presence；共享源启动失败退化本地、30 秒重连失败退化且不自动切回；独占源启动失败不退化。
- 独占单测：`exclusive: true` 首会话认领、第二会话被拒且 loop 保持 `listening: false`、不写 presence、不建订阅；同会话多 loop 共享认领；unlisten/loop 删除/断连释放后另一会话可认领；总线重启清空认领；关闭总线时仍是 ADR-0062 的非阻塞提示与 `Notice:`。
- 生命周期单测 `test/unit/wake-bus-lifecycle.test.ts`：端点命名与协议版本后缀、临时路径长度回退、PID 元数据与死 pid 清理、单实例竞争（后起者退出）、空闲 30 秒退出与连接取消、心跳超时重连、崩溃后重启新 `epoch`。用临时目录与假定时器，不靠长 sleep。
- 历史与设置单测：总线模式 `reportOutcome` 多会话合并同 key 一条 entry、`pending → woke/merged` 更新、不走 payload、写失败不影响唤醒；本地模式历史不变；`settings.wakeBus.enabled` 默认 false、解析与设置页行、无环境变量。
- 集成 `test/integration/wake-bus.test.ts`：真实独立总线进程、真实 Unix socket/Windows 命名管道、真实 `.ts` 源（`ctx.poll` 或定时 emit）加两个客户端会话：只起一次 watch、两会话各收一次并各自唤醒；杀客户端 A 后 B 继续收；杀总线后客户端重连拉起、watch 重建、游标走基线；独占源第二客户端被拒；不同项目根的项目源互不可订阅/取详情；最后一个客户端关闭后总线空闲退出。既有集成用例在默认关闭下保持全绿。
- 跨平台 CI 在 Linux/Windows 都跑端点与总线集成用例；不新增依赖（IPC 用 `node:net`、序列化用 JSON）。

## 相关

- [ADR-0056](0056-wake-sources-are-zero-import-factories.md)（部分修订：总线模式 `ctx.state` 作用域与 watch 归属；本文落定其延后项「机器级事件总线」）
- [ADR-0057](0057-wake-sources-are-typescript-workspaces.md)（`.ts` 工作区、依赖安装与信任表；总线复用检查规则）
- [ADR-0058](0058-wake-event-payload-and-detail-fetch.md)（载荷与边界块、`fetchDetail`；总线转发规范值）
- [ADR-0060](0060-wake-source-watch-takes-an-abort-signal.md)（停止顺序仍先 abort 再 `stop()`）
- [ADR-0059](0059-per-loop-params-select-a-source-instance.md)（params 决定源实例；总线身份包含 params 与 scope）
- [ADR-0061](0061-test-source-is-read-only-and-trials-in-isolation.md)（试跑保持隔离，不经总线）
- [ADR-0062](0062-exclusive-wake-source-is-a-hint-not-a-lock.md)（开启总线时独占提示变为认领拒绝；关闭时不变）
- [ADR-0063](0063-wake-event-history-is-a-sidecar-record.md)（事件历史供检查；总线模式改总线唯一写者）
- #105（本文对应票），#89、#90、#86、#88（相关并行票）
