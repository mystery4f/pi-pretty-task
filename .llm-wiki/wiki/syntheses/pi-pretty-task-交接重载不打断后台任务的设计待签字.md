---
type: synthesis
title: pi-pretty-task 交接：重载不打断后台任务（已实施，ADR-0046）
tags:
  - handoff
  - pi-pretty-task
  - reload
aliases:
  - 重载交接的设计
  - 重载老毛病
  - reload 旧实例覆盖记录
recall_triggers:
  - 重载交接
  - reload handover
  - /reload 旧实例还活着
  - 覆盖 tasks.json
  - session_shutdown reason reload
  - 重载后任务被打断
created: 2026-12-10
updated: 2026-12-10
---

# pi-pretty-task 交接：重载不打断后台任务（已实施，ADR-0046）

来源：2026-12-10 现场验收「结束一条记录」重构（见 [[pi-pretty-task-交接结束一条记录的设计待签字]]）时撞出来的老毛病。老板原话「别急着复盘，这个重载老毛病，你也处理了」。本文是设计稿，2026-12-10 老板回「可以」签字，四条全按推荐；进度见文末。相关概念见 [[扩展重载资源转交]]，文档地图见 [[pi-pretty-task-文档索引]]。

## 现象与证据（2026-12-10 实测）

会话 `01a25dfc-4111-739c-a840-bdf087487c3a`，记录文件 `.pi/tasks/<会话>/tasks.json`。

| 时刻 | 发生了什么 |
| --- | --- |
| 14:34 | 起了一批「验收 …」任务。第四组故意留在跑：进程 `bg-tkpt5`，链 `ch-6mvpv`（第一格 `bg-jgz3k` 在跑，第二格 `bg-fcts9` 等待） |
| 14:47:22 | `/reload`。新实例加载记录文件，把在跑的三条修成 `interrupted`，等待的那格修成 `stopped`（14:48:40 新实例第一次落盘时可见，四条 `endedAt` 是同一毫秒） |
| 14:49:43 | 两个进程自然跑完。**旧实例**给 `bg-tkpt5` 写 `completed`，启动并跑完链的第二格（输出文件 14:49:43，内容 `D2`），把链标 `completed`，然后整份覆盖 `tasks.json`，连写两代 |
| 之后 | 新实例 14:48:40 写入的 `bg-rb8tk`（验收 落盘）从磁盘消失；新实例的内存与面板仍是 `interrupted` / `stopped`，磁盘上是 `completed` |

## 根因

- pi 的 `/reload` 做四件事：给旧实例发 `session_shutdown`（reason `reload`）；作废旧实例的 `pi` 句柄；重新执行扩展模块（`moduleCache: false`，类和闭包全是新的）；给新实例发 `session_start`（reason `reload`）。依据：pi `docs/extensions.md` 的 reload 一节，`dist/core/agent-session.js` 的 `reload()`，`dist/core/extensions/loader.js`。
- 旧实例的 shutdown 处理（`src/index.ts:756-769`）只做四件事：`live = false`、放走前台命令、停泵、清状态栏。在跑进程的监管者、链的推进、落盘，都还在它手里。
- 新实例「加载即修复」（`src/tasks/base/task-store.ts` 的 `repairRecord` / `settleRecords`）：把 `running` 当成真重启后的遗留，改成 `interrupted`，然后缓存在自己的内存里。
- 于是同一个文件有两个写者、两份缓存，后写的赢。`src/index.ts:208-216` 注释里的原意（「记录在盘上是真相，替代实例的面板会显示结局」）在这个结构下不成立。
- 与「结束一条记录」重构无关：它只改了「结局怎么写」，没改「谁在写」。这一条是按代码判断的，没有拿重构前的版本实测。

## 方案：同一份代码就交接，代码变了就放手

### 交接什么

记录总线 `TaskSessions` 加进程 store `ProcessTasks`。`ChainTasks` 不用交：它自己不存会话状态，只被进程 store 的 `onFinish` 推着走。循环（`LoopTasks`）、Iteration、唤醒桌、前台运行器、状态栏、终端通知照旧每次加载各建各的——循环的时间表本来就在盘上，旧实例的泵在 shutdown 时已经停了。

### 怎么交接

- 新模块 `src/entry/handover.ts`，管一个进程内的交接槽，放在 `globalThis` 上（pi 每次重载都重新执行模块，模块级变量留不下来）。槽可以注入，测试传自己的。
- 槽里放三样：这份运行时代码的指纹、运行时本身、窗口期攒下的通知。
- 指纹 = 入口文件所在目录（`src/`）全部源文件的哈希。每次加载算一次（79 个文件实测约 4 毫秒）：它是「这份运行时是哪份代码建的」的身份证，要跟着运行时一起入槽，所以不能等槽里有东西才算。
- 旧实例收到 `session_shutdown` 且 reason 是 `reload`：把运行时放进槽，之后不再以「会话」的身份说话（现状：`pi` 句柄已失效，所有 `pi.*` 调用都被 `live` 挡掉）。
- 新实例在 `session_start` 里接管（pi 给工厂函数的句柄里没有会话身份，只有事件的 `ctx` 有）：槽里有本会话的东西，比指纹。相同就**接管**——新实例自己的记录总线和进程 store 把旧实例已加载的会话直接认成自己的（同一份记录、同一张在跑进程表），不再从盘加载；旧 store 不放手，继续给它启动的进程记结局，但它的 `onFinish` 绑到新实例，所以结局由新实例通知、链由新实例推进；套用新配置（`ProcessTasks.updateSettings`）；补发攒下的通知。不同就**放手**旧运行时，新建一份。
- 接管后没有「加载」这一步，所以没有修复：在跑的任务还是 `running`，面板里照旧在跑。

### 代码变了：放手

- 开发本插件时，每次改完源码的 `/reload` 都属于这一类。新旧代码同时在内存里，接管会变成「新绑定配旧运行时」，不能做。
- 「放手」= 旧运行时对在跑的进程不再写结局、不再推进链、不再落盘。进程本身不杀，自己跑完。新实例照今天的办法加载并修复，记录是 `interrupted`。
- 这和今天「退出 pi 再启动」的口径一致，也符合不在用户没要求时关他的程序。

### 窗口期

- 从旧实例入槽到新实例接管，通常几百毫秒。这期间进程若结束，数据照常写（同一份代码、同一个运行时），只有「发给会话的通知」发不出去——先攒在槽里，新实例接管后补发。
- 新实例加载失败（比如配置文件有未知键）：槽里的运行时没人接管，继续记数据、攒通知，不落任何人的盘以外的东西。下次加载成功时再接管。

## 不采用的做法

| 做法 | 不采用的原因 |
| --- | --- |
| 重载时杀掉在跑的任务 | 用户没让停，不该因为重载而停；也破坏「后台活儿不被打断」这个卖点 |
| 以磁盘为交接媒介（旧实例继续写盘，新实例重读） | 两个写者，要引入锁和合并，比交接内存里的运行时复杂得多 |
| 进程级单例运行时（循环、唤醒、Iteration 一起交接） | 能顺带解决「切会话再切回」的同类问题，但要把所有面向 pi 的调用都改成端口，改动面大好几倍；留作后续 |

## 已知不在范围内

- 切会话（`new` / `resume` / `fork`）时，旧实例仍持有旧会话的进程、写旧会话的文件；切回去时会撞上同一类问题。本轮只管 reason `reload`。
- prompt loop 的唤醒若恰好在重载瞬间还没发出去，会丢。现状相同，极少发生。
- 从没有本机制的旧版本升上来后的第一次重载，仍是老毛病：入槽的是旧代码，旧代码不会入槽。

## 影响面

- 改动：新文件 `src/entry/handover.ts`、`src/entry/source-fingerprint.ts`；`src/tasks/base/task-sessions.ts`（`release` / `takeOver`）；`src/tasks/process/process-tasks.ts`（`release` / `takeOver` / `rebind`）；`src/index.ts`（shutdown 入槽、`session_start` 接管）；`test/support/extension-harness.ts`（注入指纹与交接槽）；新增测试。`ChainTasks` 不改。
- 不改记录形状、不改工具文字、不改面板键位。
- README 加一句「重载不打断在跑的后台任务」。这是用户要学的新能力，按小版本号走。

## 等老板拍板

回「按推荐做」就全按推荐；想改哪条就只说那条。

- **范围**：只交接进程侧（进程、链），循环不交接。推荐：是。
- **代码变了的重载**：放手，进程自己跑完、记录标 `interrupted`；另一个选择是杀掉。推荐：放手。
- **记不记 ADR**：新增 ADR-0046「重载时把在跑的进程交给新实例」，`GLOSSARY.md` 加词条「Handover（交接）」。推荐：都加——有真取舍（杀 / 放手 / 以盘为媒介 / 单例），后来的评审不该再提一遍。
- **发布**：和「结束一条记录」合并成一次发布，版本 `1.13.0`（重载不打断是新的用户能力，所以是小版本号而不是补丁号）。推荐：合并。

## 签字后的做法

- 分三块交付验收，每块单独给看：交接模块加端口改造加直测，现有行为不变；组合根接入，加「同一进程加载两次」的测试；ADR、词表、README 那一句。
- 闸门逐条跑、逐条看退出码：`npm run check`、`RTK_DISABLED=1 npm run lint`、`npm run test`。
- 现场验收：留一条在跑的任务和一条链，`/reload`，看它们还在跑、结局由新实例记；再改一行源码后 `/reload`，看它们被标 `interrupted` 且之后再没人改写文件。
- 版本号、tag、Release、推送仍等老板说走。

## 签字与进度

- 2026-12-10 设计稿写完。
- 2026-12-10 老板回「可以」：四条全按推荐。
- 2026-12-10 第一块提交 `b012641`（本地，未推送，等验收）：交接模块 `src/entry/handover.ts`、指纹 `src/entry/source-fingerprint.ts`、两个 store 的端口（`release` / `takeOver` / `rebind`），直测 17 条。闸门退出码：`npm run check` 0、`RTK_DISABLED=1 npm run lint` 0、`npm run test:unit` 0（44 个文件 577 条）。现有行为不变：组合根还没接。第二、三块未开始。
- 实现时机制改了两处，四条决定和行为不变：接管发生在 `session_start` 而不是工厂函数；接管的办法是「认下旧实例已加载的会话，再把旧 store 的 `onFinish` 绑到新实例」，旧 store 不放手，进程的退出钩子不用重挂。
- 2026-12-10 第二块提交 `2ce9024`（本地，未推送）：组合根四处接线——`session_shutdown` 遇 `reload` 先等前台命令落盘再寄存；`session_start` 在读取磁盘前认领、`takeOver` 两个 store、`rebind` 旧 store 的 `onFinish`；`sendNotice` 失效时写进槽；`onFinish` 提成常量。5 条单测 + 1 条跨重载真进程集成用例；闸门全 0（check、biome 180 文件、test:unit 582 条、load-check 13 工具、全量 70 文件 816 条）。
- 2026-12-10 第三块：`docs/adr/0046-reload-hands-a-runtime-to-the-load-that-stays.md`、本文档索引一行、`GLOSSARY.md` 的 **Handover** 词条、README 新增「A reload keeps them running」。
- 2026-12-10 真机验证（会话 `01a25dfc-4111-739c-a840-bdf087487c3a`）：09:31:48 `/reload` 时日志为 `shutdown → release.begin{live:0} → released → parked`，09:31:57 `claim {found:true}`；换手后 `bg-ktqt3` 仍 `running`（记录文件 mtime 停在重载之前，没被重启修复改写），开闸后 `completed`（`crossed the reload after 175 ticks`），排队格 `bg-8oanc` 自动接上、链 `ch-oif8p` 游标到 2；换手后起的根任务通知落盘。
- 2026-12-10 踩坑（写进验证方法）：**验证交接时不要中途改 `src/`**。指纹按内容算，改一个字符就是「另一份代码」，认领会故意失败并放手（任务被标 `interrupted`）——三次 `found:false` 全由此而来。另：链的步骤按设计不单独发通知；通知落盘要几秒，查太早会误判丢失。
- 2026-12-10 残余：某次 `session_shutdown` 里 `foreground.releaseAll()` 没有返回（之后三次重载都是 `live:0` 瞬时通过），未复现，已记在 ADR-0046 的「后果」，暂不加超时兜底。
