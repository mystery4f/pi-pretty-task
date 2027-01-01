# pi-pretty-task

一个 pi 扩展包：用一个面板管理同一套 Task，按 kind 分五类——跑命令的后台进程（`process`）、定时唤醒 LLM 的循环（`prompt-loop`）、定时跑命令的循环（`cmd-loop`）、由外部事件唤醒 LLM 的循环（`event-loop`），以及把多个进程排成队列的链（`chain`）。

## Language

**Task**:
会话里一条可追踪的工作单位，有一个 id（带 kind 前缀）、名字、状态与时间线。五种 kind 共用这些字段，在面板里按页分开列，计数合在一起统计。
_Avoid_: job, bg item, background job, task list entry

**Process task**:
`kind: "process"` 的 Task。跑一条命令，有输出文件、退出码，以及被终止的原因（用户终止、超时、输出超限、进程关闭）。
_Avoid_: bg task, background job, subprocess, shell task

**Llm loop task**:
`kind: "prompt-loop"` 的 Task。不跑命令；到点把一段预置 prompt 送进会话，唤醒 LLM 跑一轮。有间隔或 cron 表达式、prompt（落盘为 Prompt file）、最大触发次数、下次触发时间。
_Avoid_: cron, timer, scheduler, job, watcher, loop（单独用时含义太宽）

**Prompt file**:
Llm loop task 与 Event loop task 的提示词落盘成的那一个文件：每一发从它读出正文送进会话，所以改它不必重建 loop 就生效，改文件对下一发生效、对正在跑的 turn 不生效。地址由 loop id 派生，用户与模型都不提供路径（ADR-0024）。记录上的 `prompt` 是创建时的原文兼重建源，不是真源——只有文件缺失或不可读时才用它重建。
_Avoid_: prompt path, prompt template, template file

**Cmd loop task**:
`kind: "cmd-loop"` 的 Task。到点跑一条命令，每次触发产生一个普通的 Process task 作为子记录。和 Llm loop task 共用一个调度器，区别只在触发后做什么。
_Avoid_: shell loop, cron job, monitor

**Event loop task**:
`kind: "event-loop"` 的 Task。不排档期：收到 Wake event 才唤醒 LLM 跑一轮，把 loop 的 prompt 送进会话，末尾附一行纯数据 `wake event: <source> · key <id>`（合并多条时 `keys k1, k2, k3 (+N more)`）；事件带 payload 时在数据行后追加 `<wake-event source="..." key="..." trusted="false">` 边界块（截断加标记）。创建时可带 `params` JSON 对象给出本 loop 自己的参数（非机密配置；与源文件旁可选 `<stem>.params.json` 的固定默认值按顶层浅合并，loop 同名键胜出，合成生效参数来选择源实例，同 `id` 不同生效参数是不同 Wake source instance，ADR-0059 / ADR-0065）；新建后要显式 `listen`；上一发没结束时到达的事件挂起合并（最多 5 个 key 加总数），当前发结束后补一次唤醒，仍守 30 秒最小间隔。guard、Prompt file、Iteration 与 Llm loop task 共用同一套。
_Avoid_: trigger loop, signal loop, watcher, event listener

**Wake source**:
使用者写的一个 `.ts` 文件，放在 `pretty-task/sources/` 约定目录里（用户级或项目级），把外部世界发生的事报给插件；插件提供基座与 `ctx` 入口，并随包带三个内置 GitHub 源（`github` 通知、`github-pr` PR、`github-issue` Issue，均经已登录的 `gh` CLI 轮询，无配置文件）；其余具体源由使用者提供。导出 `(ctx) => ({ id, describe?, exclusive?, watch(emit, signal?), stop() })`（`exclusive?: boolean` 仅在占用固定本地端口、外部单会话/单连接限制或本机设备/文件锁时声明 `true`；普通出站轮询、WebSocket、IMAP 不声明，插件也不按 IP/端口推断；缺省为共享），工厂阶段不碰 I/O，副作用全在 `watch()` 里；`signal` 可选，停止（最后 unlisten、reload、会话退出）时插件先 abort 它，源仍须实现幂等 `stop()`。源文件旁可选一个 `<stem>.params.json` 提供固定默认参数；工厂按生效参数分实例被调用：`ctx.params` 是规范化并深冻结的生效参数对象（源默认值与 loop 参数按顶层浅合并，loop 同名键胜出；无配置文件且 loop 无参数时为 `undefined`），同一文件不同生效参数各是一个 Wake source instance。源按 TypeScript 工作区加载（Node 原生类型剥离，只收可擦除语法），工作区自带 `package.json` 与生成的 `tsconfig.json`，允许第三方依赖，reload 检查配置并自动安装依赖。项目级源要显式信任后才加载；同一 `id` 按内置 > 用户级 > 项目级取一个，其余跳过并通知。
_Avoid_: trigger, watcher, connector, plugin, integration

**Wake source instance**:
同一 `id` 的唤醒源按生效参数分出的独立实例：`(sourceId, canonical params)` 相同的一组 loop 共享它（这里的 `params` 是源级固定默认值与 loop 自己的 `params` 顶层浅合并后的生效参数，ADR-0065），无配置文件且无 loop 参数是单独一种身份（保留旧的 watch 键、state 路径与 `ctx.params === undefined`）；每个不同生效参数各有自己的工厂调用、`watch()`、`ctx.state` 隔离键与监听引用计数，互不可见；事件去重仍按 loop 各自独立（ADR-0059）。生效参数按递归键排序的 JSON 规范化后比较；loop 记录只存 loop 自己的 `params`，不写回源默认值。参数与源配置文件都只放非机密配置——令牌、密码放环境变量或 `ctx.dir` 旁的凭据文件，不进 `params` 或 `.params.json`（会落盘、进 presence 并被列表与面板显示）。
_Avoid_: clone, connection, watcher, trigger

**Wake bus**:
每个 `agentDir` 一个按需启动的机器级后台进程，在 `settings.wakeBus.enabled` 开启时持有该 agent 目录下所有经总线监听的 Wake source instance 的唯一 `watch()`，按实例序号把 Wake event 扇出给订阅的 pi 会话；不写 loop 记录、不做去重、不决定唤醒，最后一个客户端断开 30 秒后退出。总线是独占源的唯一裁决点；关闭设置时行为与每会话本地 watch 一致（ADR-0064）。
_Avoid_: message queue, broker, daemon hub

**Session cursor**:
每个会话在每个总线实例事件流里的阅读位置 `{ epoch, seq }`，落在 `<cwd>/.pi/tasks/<sessionId>/sources/bus-cursors.json`；先记 loop 结局再推进游标。同一 `epoch` 重连且实例重放环仍覆盖时从 `seq + 1` 补发，游标过期、无游标或换了 `epoch` 走基线不回放。它和源自己的 `ctx.state` 游标、loop 的 200-key 去重环互不替代（ADR-0064）。
_Avoid_: ack, offset

**Source params config**:
源文件同目录下可选的 `<stem>.params.json`（如 `mail.ts` 旁 `mail.params.json`，只适用于用户级/项目级 `.ts` 文件）：顶层普通 JSON 对象，对象本身就是该源的固定默认参数（无包装层；UTF-8，可带开头 BOM；纯 JSON 值，递归键排序规范化后不超过 4096 字节，空对象 `{}` 合法）。在源加载时读取，与 loop 自己的 `params` 按顶层浅合并（loop 同名键胜出，嵌套对象与数组整体替换）得到生效参数；配置文件存在时生效参数总是对象（`{}` 与无配置分开），没有配置文件时行为不变。配置在项目源信任检查后、import/工厂之前读取校验；文件缺失正常，读取/解析/形状/超限错误只跳过该源并以 `invalid-config` 报告配置路径原因，不影响其它源。只在显式 reload 时重新读取；只改配置不算改源码、不失效源码信任，但归为 `changed` 重建活动实例；配置非法或实例失败时保留旧实例。配置文件是数据不是代码，禁止放凭据。
_Avoid_: defaults file, config.ts, source config module

**Autostart declaration**:
源文件同目录下可选的 `<stem>.autostart.json`（只适用于用户级/项目级 `.ts` 文件；与 `<stem>.params.json` 是两回事——`.params.json` 是并入每个 loop `ctx.params` 的固定默认参数，`.autostart.json` 是启动声明，它自己带 loop 的 prompt，不并入 `ctx.params`）。纯数据严格 JSON（可带 BOM），声明在满足条件时新会话应在该源上自动建一个 event loop 并开听。`when` 可缺省（恒成立），键只 `env`（会话进程里该变量存在且非空→成立）与 `path`（相对会话目录，存在即成立；绝对路径照用），两个都写须同时成立；`loop` 是 `pretty_task_loop_create_event` 字段子集：`prompt`（必填、非空）、`name`、`params`（循环实例选择器，≤4096 字节）、`guard`、`maxFires`、`expiresIn`，不允许 `schedule`/`source`/`command`/`listen`。未知键一律无效；文件不参与信任哈希、无需信任即可读，声明无效也不连坐源（源照常加载，只在 `wake_sources` 的 `autostart` 标 `invalid` 并记日志）。求值只在会话 `attach` 与 `reload` 结束时对已加载源进行：条件成立→按声明建循环（`EventLoopTask.autoStartFile` 记声明文件绝对路径）并 `listen`（已有 `running` 未听的补听，`paused`/`completed` 不动），条件不成立→对在听的匹配循环 `unlisten` 但保留记录；建/听/停听失败只按源恢复失败同一路记 `could not autostart …` 并落在 `autostart.problem`，不抛出。改声明只影响之后新建的循环；删声明不会删循环（已建循环从此就是普通事件循环）；同会话手动删掉该循环后 reload 且条件仍成立会再建一个（永久停：删声明或把 `when` 改假再 reload）。已加载的文件源还可在基础对象上实现可选 `autostartWhen({ cwd })`（ADR-0071）：宿主只在 `attach`/`reload` 且声明有效时调用，与侧车 `when` 取合取；返回值只认布尔，`throw` 给原因，非布尔/抛错/拒绝/3 秒超时都算不成立并记 `could not evaluate autostart condition for <sourceId>: <原因>` 与 `autostart.problem`，源照常加载可听；不随 `loop.params` 实例变化（ADR-0070、ADR-0071）。
_Avoid_: trigger config, autostart rule, session startup file

**Wake event**:
Wake source 报出的一件事，`{ key, at, payload? }`。`key` 是同一件事永远相同的标识，由插件用每个 loop 记录里最近 200 个 key 的窗口去重；payload 可选，是不可信外部内容的限长预览（字符串原样、其它值格式化 JSON，超长截断并标记，不落盘、不进去重键）。
_Avoid_: signal, notification, payload

**Wake event history**:
每个唤醒源一份旁路历史文件 `<agentDir>/pretty-task/history/<safeSourceId>.json`（原子写入，最多保留最新 500 条，重启和 reload 后仍在，删除文件即清空，损坏或形状错误的文件按空历史读取）。源每报出一个通过或未通过校验的事件只记一条 `{ at, source, key, outcomes }`，`outcomes` 按 loop 记录结局（`loopId` + `woke` / `merged` / `deduped` / `pending` / `dropped` / `invalid`；尚未归属任何 loop 的拒绝或迟到事件 `loopId` 为空）。只存 key 与结局，不存 payload；写失败静默吞掉；纯检查用途，绝不反向影响 200-key 去重环、pending key 计数或唤醒/合并语义（ADR-0063）。面板源详情（列表页按 `w`）、event loop 详情与 `pretty_task_loop_list` 的 `history:` 块会读取它。
_Avoid_: wake log, event log, payload archive

**Wake detail**:
按 key 从已加载 Wake source 取回的完整内容：模型调用 `pretty_task_wake_detail` 时现取，源通过可选 `fetchDetail(key)` 提供，不落盘、不去重。输出同样限长、转义并标 `trusted="false"`，明确是不可信外部内容。
_Avoid_: cached body, full payload

**Listening**:
Event loop task 的会话级开关：`listen` 是「这个 loop 要收这个源的事件」（幂等），`unlisten` 引用计数，某个源实例的第一个监听者才让它 `watch()`、最后一个 `unlisten` 才 `stop()`（同源不同生效参数各算各的，ADR-0059 / ADR-0065）。记录里的 `listening` 只存意图，重启据此恢复；默认（`wakeBus.enabled` 关闭）多会话各听各的，没有机器级锁，只留按实例记的 presence 供面板显示谁在听。源可声明 `exclusive: true`；另一个会话已在听同一源时，面板、listen 结果和 `/pretty-task-test-source` 只显示 `Notice:` 提示，不设锁、不拒绝监听，presence 也不变（ADR-0062）。`wakeBus.enabled` 开启且经总线时共享源只起一个 watch，每会话仍有自己的订阅、Session cursor 与 200-key 环；独占源由总线只接受第一个订阅会话认领，其他会话的 listen 收到 `exclusive-claimed` 拒绝且 loop 保持未监听（ADR-0064）。
_Avoid_: armed, subscribed, watching

**Fire**:
任一种 loop task 的一次触发：Llm loop task 与 Event loop task 落成一条 Iteration，Cmd loop task 落成一个子 Process task。落点不同，触发本身是同一个概念，所以代码（`LoopFire`）与面板（`fire 3`）对三种 loop 都用这个词。
_Avoid_: run, tick, execution, invocation

**Foreground run**:
本扩展替内置工具 spawn、正在被某个工具调用等待的那条命令。它还不是 Task，不在面板里、没有记录；只有被改道（或跑完）时才落地。同一时刻可以有多个（并行工具调用），所以「当前前台命令」这个说法只在恰好一条时才成立。
_Avoid_: running command, live process, session command

**Blocked run**:
带 `wait: true` 的 `pretty_task_bg_run` 起的那条 Process task，从起进程起到调用返回之间。与 Foreground run 的分界是记录何时成立：Blocked run 从第一毫秒就是 Task——有记录、进面板、计入 `maxRunningTasks`，等它的调用只是 `session.waiters` 上多一个等待者，不是另一套生命周期。等待有四种结束方式：任务结束（含 `timeoutSeconds` 到点杀树，`stop: "ended"`）、调用方 Esc（`stop: "aborted"`）、调用方自己的 `waitSeconds` 到点（`stop: "deadline"`——只结束等待，任务不动，不画卡，ADR-0027）、`ctrl+shift+b` 放走调用（`stop: "released"`，只放走调用、不碰进程；沿用 ADR-0020 的回执与那张 `task-detached` 卡，`trigger: "shortcut"`，所以用户看见的和一次前台改道一样，ADR-0025）。不写 `waitSeconds` 时等待 120 秒（ADR-0045），到点只结束这次等待。发起它的那次工具调用本身叫 blocking call。
_Avoid_: foreground run, sync task, foreground task

**Run choice**:
每次起命令前的二选一。占前台的普通 `bash`：几秒就结束的琐事。命令自己会结束、结果正是下一步的前提：带 `wait: true` 直接等，`waitSeconds` 缺省 120 秒，估错只让这次调用先返回一次、任务照跑（ADR-0045）。本回合还有别的活要起，或结果现在不用：不带 `wait`（真后台），先干别的，回头用 `pretty_task_bg_logs` / `pretty_task_bg_grep` / 对更早起任务的 `pretty_task_bg_wait` 取结果。永不结束的命令（dev server、watcher）起一次后台后用 `pretty_task_bg_logs follow` 看，绝不把 `tail -f` 当任务起；对上一次调用刚起的任务再 `bg_wait` 不属于任何一格，那次等待本该在 run 里。规则写在使用规范（Usage spec）里随插件注入，装好即生效，不靠人写进配置文件（ADR-0028、ADR-0032）。
_Avoid_: wait policy, blocking strategy, sync mode

**Usage spec**:
注入到系统提示词 `<pretty-task>` 节的那份插件使用规范：调用之间的关系——同一轮里几条命令怎么排、任务和读它的那趟轮次怎么配、被杀掉的任务算什么。按工具分块，一条规则只写在它那个工具的块里，别的工具名出现时只能是「不要用我」的否定句；跨工具只剩「一个任务只挂一个唤醒通道」一条。只在会话确实持有本插件工具时注入，`before_agent_start` 里写进 `systemPromptOptions.sections` 的同一个键，不重建记录，所以既不会重排序也不会让前缀缓存失效（ADR-0032）。
_Avoid_: guidelines, prompt, instructions

**Run ordering**:
同一轮里多条命令怎么排：互不冲突（不写同一输出目录、端口或锁）就一起起，有先后依赖用 `after` 排队而不是一轮轮手等，只有真冲突才串行。判据只看冲突面，不看命令长短（ADR-0028 修订 2026-11-30、ADR-0032）。
_Avoid_: parallelism, batching

**Detached**:
一条前台命令被改道而成的那条 Process task：进程没重启，只是不再有人等它的结果。记录带 `origin: "foreground"`，在面板里与普通 Process task 同页同行，用 `pretty_task_bg_logs` / `bg_wait` / `bg_kill` 一视同仁。改道不是失败也不是取消：Esc 仍是「杀掉」，改道是「放它走」。
_Avoid_: promoted task, adopted task, transferred job, bg-ified

**Signal**:
一次 Fire 的结局 `signalled`：Cmd loop task 声明了 `notifyExitCodes`，而这一发退出的码在列表里——检查有话说，loop 本身没坏。它不移动下次触发时刻、不进失败连击，只在闩从落着变成立起时唤醒一轮。列表外的非零码仍是 `failed`，照旧退避。手动发（`pretty_task_loop_fire`）可以记成 `signalled`，但永不立闩——手动跑一次是探针，不代表到点那一发观测到了什么。注意两层说法不同：那一发的**子进程**仍记 `failed`（进程只看得见非零退出码），`pretty_task_bg_status` / `bg_wait` 报的就是这个；`signalled` 是 loop 层的判决，看它要读 `loop_list`。
_Avoid_: alert, notification, event, warning

**Latch**:
Cmd loop task 的 `signalRaised`：信号已经报过、还没被清除。落闩只有两条路——一发 `success`（`exit 0` 就是「条件已清除」），或人手动清（`action="clear-signal"`）。被 skip 的那一发不落闩，所以漏一格不会压住下一次报告。它挂在「观测到信号」这个事件上，不是「唤醒已被处理」的账本：脚本自己记住「已通知」、条件没变就 `exit 0` 的写法完全成立，那一发顺手落闩，之后条件再变才重新唤醒。
_Avoid_: flag, state, dedupe, suppress

**Guard**:
唤醒模型的 loop（Llm loop task 与 Event loop task）的可选闸 `guard: { path }`：只有这个路径存在时，到点的那一发才唤醒会话（ADR-0033）。被拒的一发落进 `consecutiveRefusals` 与 `lastGuardRefusal`，不推进 `fires`、不产生 Fire 与 Iteration、从不唤醒模型；闸打开后的第一发通过即清空两者。它只在到点那一刻评估，所以标记文件出现后最多再等一格档期。命令 loop 没有 guard——它的退出码就是闸。
_Avoid_: condition, precondition, trigger filter, predicate

**Chain task**:
`kind: "chain"` 的 Task。自己不跑任何进程，只持有一条队列（`steps`，按顺序的 Process task id 数组）和游标。一次只跑一格：当前格退出码为 0 才推进；非零则链失败，余下各格标为 `skipped`；用户终止则余下各格标为 `stopped`。
_Avoid_: pipeline, workflow, DAG, batch

**Step**:
Chain task 队列里的一格，本身就是一个普通 Process task，`parentId` 指向所属链。它不单独占面板一行。
_Avoid_: stage, phase, node, stage task

**Iteration**:
Llm loop task 与 Event loop task 的子记录。一次触发对应一条，记录那一轮里实际调用了哪些工具、跑了哪些命令。它不是 Task，不在列表里单独占一行，只在该 loop 的详情里展开。turn 关闭时把它的结局（`end`：`healthy`、`failed`、`aborted`、`unobserved`）一起写进记录，行、Iteration 页和工具文本都读这一个字段，不从「有没有调工具」反推——所以 provider 放弃的那一轮不会一边是 `completed` 一边是 `failed`。
_Avoid_: run, round, execution

**Retry**:
一次 Fire 的 turn 撞上 provider 错误、pi 正在替它重试时留下的那条事实：`attempt` 数已经失败的尝试（第一次也数），`maxAttempts` 是 pi 的重试预算（`retry.maxRetries`，默认 3）。行上印成 `retry 2/4 · 529`，分母是这一轮允许的全部尝试——预算加第一次尝试，所以预算 3 读出 4；`· 529` 是失败带回来的状态码，没带就不印。Iteration 页的 Retry 字段是同一句话，且 turn 结束后仍留着最后一次重试；行上的只属于还没结束的 turn，一结束就不印了——它不同于失败连击（`failureStreak`）：重试说的是这一轮还在试，连击从那一发放弃之后才开始数。
_Avoid_: rerun, try, throttle

**Empty fire**:
一次 Fire 的 turn 已经关闭、结局是 `healthy`、却一个工具都没调用：花了一次模型调用，什么也没推动。面板把它当事实印出来（`0 calls`），只有连续两次才标记（`2 empty in a row`）——先读文件再动手的 turn 是合法的，第一次不该被当成卡住。provider 放弃的那一轮（`end` 是 `failed`）和 provider 一声没吭、turn 静默关闭的那一轮（`end` 是 `unobserved`，见 Iteration）都不是空转，被 abort 或被进程带走的 turn 也不算：它们都没得到干活的机会。
_Avoid_: idle fire, no-op, quiet run

**Schedule**:
一次触发的时间规则，两种写法归一成一个「下次触发时刻」函数：间隔简写（`30s`、`10m`、`2h`）与五段 cron 表达式（`0 9 * * 1-5`，本地时区）。六段（含秒）明确拒绝，秒级改用间隔。
_Avoid_: trigger, timer, recurrence

**Name**:
一条 Task 的用途描述，人写给未来的自己看，例如“为 CI 生成 changelog”。它不承担区分职责（那由 id 前缀承担），也不重复命令原文；缺省时回退到派生值（进程取命令首行，循环取 prompt 首行，链取第一格的名字）。
_Avoid_: label, title, description, 任务名

**Panel**:
打开在一屏之上的 `/pretty-task-tasks` 视图，三个标签页：`Processes`、`Loops`、`Chains`。每页只列根（链的步骤与命名循环的触发布单独成行），展开根才看到它的步骤、触发或 Iteration；在列表页按 `s` 可切入配置视图查看与编辑运行期配置。
_Avoid_: dock, dashboard, overlay, task manager

**Summary line**:
面板关闭时，编辑器上方那一行：有多少 Task 在跑、多少已结束，以及怎么再打开面板。它不占状态栏那一行，因为状态栏是与其它扩展共用的。
_Avoid_: status line, header, footer, ticker

**Search mode**:
面板里按 `/` 进入的过滤状态：输入即按「子序列」匹配 Name、id、命令或 prompt、状态词与 kind 词（`dbg` 能命中 `deploy-bg`）。命中的字符在行内高亮；排序先看命中质量——连续命中和词首优先、字段越短越靠前——再按 `updatedAt` 降序，空查询只按时间不重排。命中的词不在行上（`command`、`prompt`，或链自己的 name 已被步骤取代）时，行尾注明 `via command` / `via prompt` / `via name`。`alt+q` 第一次退出搜索并保留过滤条件，再按一次关闭面板。
_Avoid_: filter box, query mode, find

**Settings**:
扩展的运行期配置，按四层来源从高到低决出当前生效值：环境变量（`env`）、项目配置文件（`project`）、全局配置文件（`agent`）、内置默认值（`default`）。环境变量作为冻结的最高覆盖层保留现有十个键，后续新增配置只进配置文件；面板配置视图展示每项的生效值与来源标记，并按项目或全局作用域落盘。
_Avoid_: config, preferences, options, flags

**Kind module**:
一种 Task kind 在自己的文件里回答自己的问题。记录面是 `TaskKindRecord`：`decode` 从文件里读出一条记录，`repair` 收拾重启留下的「还在跑」，链另有 `settle` 一次看全表——它的结束取决于它持有的步骤。页面面是 `TaskKindPage`：行的词、详情页、详情里的输入。两张表都是 `Record<TaskKind, …>`，所以多一种 kind 是编译错误，而不是一份逐处的清单；一种 kind 的知识只许住在它的两个模块里，别处一律问表（ADR-0041）。
_Avoid_: per-kind switch, kind handler, strategy, kind adapter

**Ending**:
一条 Task 的结局：状态落成六个结束词之一（`completed`、`failed`、`killed`、`interrupted`、`stopped`、`skipped`），`endedAt` 与 `updatedAt` 写同一个时刻（ADR-0010），loop 的记录同时不再有下次触发。结局只成立一次，先写下的那次为准：晚到的退出、第二次终止、重启后跑了两遍的修复，都改不动一条已结束的记录。落哪个词、为什么，由各自的 kind 判——退出码、谁终止的、哪一格失败——结局只负责写下这个结论，原因由 kind 附上，所以五种 kind 的结局是同一种写法。撤回只有一种情形：已 `completed` 的链又被追加了一格，链回到 `running`，结局与原因一并清掉；`failed`、`killed`、`interrupted` 的链不撤回。Fire 与 Iteration 各有自己的结局用词，不属于 Ending。
_Avoid_: final state, terminal status, completion, closure
**Handover**:
`/reload` 换掉一份代码时，旧的那份把运行时（已打开的会话、记录、仍在监管的进程）留在跨模块重新求值仍存在的地方（`globalThis`），新的一份在读取磁盘之前认领它。只有「同一份代码」才认领：`src/` 的指纹在加载时算一次，指纹不同就放手——旧 store 不再写记录，进程自己跑完，新的一份把它按重启处理。交接只交进程侧，Loop 的时间表随实例重建，Iteration 不跨重载；窗口期里发不出去的通知先攒着，由认领的那份代发。
_Avoid_: takeover, migration, state transfer, hot reload
