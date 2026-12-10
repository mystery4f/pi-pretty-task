# 0046 — 重载把运行时交给留下来的那份代码，而不是各读一份
## 状态
已接受（2026-12-10）
## 背景
- pi 的 `/reload` 只是把整个扩展实例**作废**，不是杀掉：旧实例的 `setInterval`、store 和磁盘写入照跑；新实例又把同一份 `tasks.json` 读进来，把 `running` 修成 `interrupted`。两边轮流写，最后写赢的那份说了算。
- 实测（2026-12-10，会话 `01a25dfc-4111-739c-a840-bdf087487c3a`）：重载后一个还在跑的后台任务在盘上从 `running` 变成 `interrupted`，等它自然跑完，旧实例又把它改写成 `completed`——同一个 id 出现两个结局，期间链也停住不推进。
- 修法不能是「让旧实例停手」：pi 作废实例后，它发起的任何 `pi.*` 调用都会抛，而进程的退出事件仍然落在它手里，结局恰恰是重载之后才到的。
## 决策
- **交接槽放在 `globalThis`，按会话状态目录分格。** `/reload` 会重新求值模块，模块级变量留不下来；槽是两份代码唯一都够得着的地方。每个会话一格，一个运行时只交给替换它的那份代码。模块是 `src/entry/handover.ts`：`park` 旧实例、`claim` 新实例、`stash` 窗口期里发不出去的通知。
- **认领发生在 `session_start`，在任何磁盘读取之前。** 认下的运行时包含已打开的会话与仍被监管的进程，所以一条在跑的任务保持 `running`、不再被「重启修复」，排队的一格照常接上。接管不重挂进程退出钩子：旧 store 继续给自己启动的进程记结局，`rebind` 只把「结束以后通知谁」换成新实例的闭包。
- **只交进程侧。** Loop 的时间表随实例重建，Iteration 的记录不跨重载；把这两样也交出去，交的就成了整份扩展状态，而不是「还在跑的东西」。
- **同一份代码才认领。** `src/entry/source-fingerprint.ts` 在加载时对 `src/` 下每个文件做一次 sha256（几毫秒，每份代码一次）。指纹不同——代码在两次加载之间被改过——就放手：旧 store 不再写记录，进程自己跑完，新的一份按重启处理。半改完的工作区因此不会驱动另一份代码打开的记录。
- **通知不许从失效的实例发出。** `sendNotice` 在 `!live` 时不再调 `pi.sendMessage`（会抛），改写进槽；认领的那份代发。`onFinish` 从 store 构造参数提成常量，正是为了让旧 store 能被 `rebind`。
- **关机时先放走前台命令，再把运行时留在槽里。** `session_shutdown` 在 `reload` 分支上等 `foreground.releaseAll()` 落盘：接管方随时会认领，被接管的记录必须先在盘上（ADR-0020）。
## 后果
- 重载后任务照跑、链照推进；同一件事只有一个结局，通知由留下来的那份发一次。
- 代码变了就放手，被接管的记录按重启修复标成 `interrupted`——这是设计内行为，不是故障。
- **有界等待**：2026-12-10 有一次 `session_shutdown` 里 `foreground.releaseAll()` 没有返回（后续三次重载都是 0 条前台命令、瞬时通过），未复现。修法不是继续等：`releaseAll` 现在最多等 5 秒，超时返回 `false`，关机路径不 park，改为 `handover.letGo` 让旧 store 停手；新实例把仍在 `running` 的记录按重启修复标成 `interrupted`（ADR-0007），所以「这次重载没有交接」在盘上是看得见的（[#76](https://github.com/mystery4f/pi-pretty-task/issues/76)）。
## 增补：任务可以拒绝交接（[#70](https://github.com/mystery4f/pi-pretty-task/issues/70)，2026-12-10）
上面写的是默认值，不是唯一值。会改动外部世界的命令（重写文件、打生产接口）不该在一份它没启动过的代码下跑完，所以 `pretty_task_bg_run` 收一个 `onReload`：
- `handover`（默认，不写进记录）就是本文描述的全部行为。
- `detach`：关机路径在 park 之前先调 `ProcessTasks.endForReload()`，走普通停止路径（`killReason: "shutdown"`）杀掉进程树，再把 `error` 写成点名 reload 的一句话。新载看到的是已结束的记录，不会认领、不会补发通知。
- 停止失败（树没死）时记录同样写明，任务仍会被交接——这是停止的失败，不是开关的失败。
- 链步骤继承排队它的那次调用的值；没有链级开关。`restart` 不受影响：重启修复照旧把在跑记录标成 `interrupted`。

## 相关
- [ADR-0010](0010-task-recency-is-persisted.md)：`endedAt` 与 `updatedAt` 同一时刻
- [ADR-0020](0020-foreground-command-detaches-to-a-task.md)：前台命令在关机时先落成任务
- [ADR-0027](0027-waitseconds-bounds-the-blocking-call.md)：有等待者时不重复通知
