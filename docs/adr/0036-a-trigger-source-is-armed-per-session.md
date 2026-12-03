# 0036 — 触发源默认不武装：手动启动只对当前会话生效，一台机器只有一个持有者

## 状态

已接受（2026-12-03）

## 背景

ADR-0031 定下了公开面（`pi-pretty-task/sources` 子路径、`TriggerSource` / `TriggerSignal` / `pollSource`）和发现规则（两层 `sources/*.mjs`），但没有说清楚「发现之后谁开始接收」。如果 `session_start` 扫到文件就 `watch()`，同一台机器上跑着几个 pi 会话时，一条外部事件会推给每一个会话：每个会话各起一次 `pump()`、各唤醒一次模型。九个会话就是九次模型调用，一条邮件或一次 CI 结束能放大成一队唤醒。

这不是去重键能救的：`key` 去重只在一个 loop 的记录内成立，而每个会话的 loop 记录在自己的 `.pi/tasks/<session>/` 下，彼此看不见对方。所以缺的是「谁被允许听」这一层：source 只报告发生了什么，插件决定这意味着什么、谁去响应。

## 决策

### 一、`trigger` 只声明接受，不等于监听

loop 记录上的 `trigger: { source, key? }` 表示「这个 loop 接受这个 source 的触发」，不代表插件正在听。发现是登记，不是启动。没有显式武装的 loop，source 发出的任何信号都与它无关，`nextFireAt` 不动。默认值是「没武装」，不是「开机就听」。

### 二、武装是会话级的手动动作，挂在 `pretty_task_loop_update` 上

`pretty_task_loop_update` 增加 `action=arm` 与 `action=disarm`，不再新增第 12 个工具。理由：

- 工具文字顶在 15,700 字符的硬上限上（实测 15,697），新增一个工具的名字加描述约 60 字符，必须从别处删等量文字，代价大于两个枚举值。
- `arm` 不是新入口，是 loop 上的状态动作，与 `pause` / `resume` / `rearm` 同类。`update` 已有五个 action，加两个不改变它的语义边界。独立成 `pretty_task_loop_arm` 也与既有 `rearm` 只差三个字母，容易被认错。

`arm` 时把当前会话写进记录：`armedSessionId` 与 `armedAt`。source 从记录的 `trigger.source` 读，所以 `arm` 一票一 loop。`disarm` 清掉这两个字段并释放租约。记录本身活在那个会话的任务目录里，别的会话读不到它，所以不需要第二道判据。

### 三、租约：一台机器上同一个 source id 只有一个持有者

武装时尝试取得 `$PI_CODING_AGENT_DIR/pretty-task/sources/<source-id>.lease`：

```json
{ "sessionId": "01a2…", "pid": 56400, "heartbeatAt": 1759000000000 }
```

- 已有持有者且 `pid` 仍活着、`heartbeatAt` 不超过 90 秒：拒绝，理由点名持有者的 `sessionId` 与 `pid`，不静默改写。
- `pid` 不在，或心跳超过 90 秒：判为陈旧，可以接管；接管的会话在通知里说明自己接了一条陈旧租约。
- 续租挂在已有的 pump 定时器上（`src/index.ts:675` 的 `setInterval`），不新增定时器；心跳间隔 30 秒。
- `disarm`、`session_shutdown`、loop 被删除时释放租约；释放用 `rm` 加 `force`，重复释放不报错。

### 四、恢复的是监听，不是欠下的事件

同一个 `sessionId` 回来（重启或 resume）时，`armedSessionId` 等于它的 loop 恢复监听，不需要重新按一次。

但 watch 从启动那一刻起算：启动前就已经在目录里的信号文件一律当作积压，跳过、不投递，并在通知里报「跳过 N 条积压信号」。恢复监听与重放旧事件是两件事，混在一起，一次重启就能把积压的几十个文件变成几十次唤醒。

### 五、命中之后的路径不变

`arm` 收到 `TriggerSignal` 后：`key === record.lastSignalKey` 则丢弃；否则**先落盘** `lastSignalKey`，再把 `nextFireAt` 设成 `max(now, (lastFireAt ?? 0) + MIN_FIRE_GAP_MS)`，最后 `pump(now)`。顺序反了，崩溃窗口里的事件会被重放。命令闸（ADR-0035）不在这条路径上：闸在调度到期那一刻评估，事件能不能提前唤醒由这里的 `arm` 决定。

### 六、失败隔离沿用 ADR-0031

`import()` 失败只禁用那一个文件；`watch()` 抛错或返回永不结束的 promise 被包住，不传导到 pump；`stop()` 不无限期 await。取租约失败同样只影响这一条 source，不影响同一会话里其它已在跑的 loop。

## Considered Options

- **发现即 watch（ADR-0031 的原形状）。** 单机单会话时最省事，多会话同机时就是触发风暴的来源，被否。
- **每个会话各自接，靠 `key` 去重。** `key` 只在一个 loop 的记录内生效，跨会话没有共享台账，等于不设防，被否。
- **不恢复武装，重启后必须重新按一次。** 风暴为零，但每次重启都要人手一下；而「回到这个会话」本身就说明是同一个人、同一件事，被否。
- **只靠 `pid` 存在性判陈旧、不心跳。** 少一个写入点，代价是 `pid` 被系统复用时会把活着的持有者判成陈旧，被否。

## 后果

- loop 记录新增可选字段 `trigger`、`armedSessionId`、`armedAt`、`lastSignalKey`；老记录没有这些字段，行为与今天一致。
- 一份外部事件在一台机器上最多唤醒一个会话；同一会话里多个 loop 引用同一个 source 时各自 `arm()`，由 `lastSignalKey` 各自去重。
- 多出一个租约文件与一次心跳写入。它不在 `outputs` 里，也不参与 retention 清场，要单独在 `disarm`、关机、删除时清理，否则陈旧租约残留。
- 面板与 `loop_list` 要能回答三件事：武装了没有、谁持有租约、开机时跳过了几条积压。
- `existing` 的命令闸、`pollSource` 骨架、`TaskKind` 四臂、store 版本都不动。

## 手动动作

- `pretty_task_loop_update` 的参数描述加 `arm` / `disarm` 两个值，同时从别处删掉等量文字；`node scripts/tool-text.mjs` 先测基线与改动后。
- README 的循环小节补一条武装示例：先 `arm`，再让外部进程投放信号；写明「没武装就不响」。
- 面板的 `Guard` 行之后补武装状态（armed 于哪个会话、租约持有者、跳过积压数），截图若因此变化则重拍。
- `.llm-wiki` 的文档索引页登记本 ADR，并注明它修正了 ADR-0031「发现即听」的部分。
