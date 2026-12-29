---
type: source
title: 总线唤醒静默回落本地 watch 及判别法
status: insight
category: bugfix
created: 2026-12-29
updated: 2026-12-29
slug: wake-bus-silent-local-fallback
---

# 总线唤醒静默回落本地 watch 及判别法

两个 pi 会话各自给 demo-file 建了 event loop 并 listen，向 demo-trigger.txt 写值后两边都收到 `loop-wake`，但事件走的是各自会话的本地 watch，不是总线。

根因：`~/.pi/agent/pretty-task/sources/demo-file.ts` 里 `import { trim } from "lodash"`（CJS 具名导入）。总线守护进程用 Node 原生动态 `import()` 加载源（`src/sources/bus/daemon.ts:215`），报 `load-failed: could not load source demo-file: Named export 'trim' not found. The requested module 'lodash' is a CommonJS module...`；会话内 pi 会转译 TS，所以本地 watch 能用。订阅失败后 `src/tasks/loop/event-runtime.ts:1333` 记一句 `wake bus subscribe failed ...; falling back to a local watch`，但 `src/index.ts:396` 构造 `EventRuntime` 没传 `log`（`src/tasks/loop/event-runtime.ts:254` `this.log = options.log ?? (() => undefined)`），整条回退静默。

判别三处证据（history 不区分，两条路都写它）：
- `~/.pi/agent/pretty-task/bus/state/user/<sourceId>.json`：总线 watch 运行时由守护进程写 ctx.state；
- `<repo>/.pi/tasks/<sessionId>/sources/bus-cursors.json`：只有成功订阅总线才有，epoch/seq 随事件推进；
- WakeBusClient 查 daemon status：`subscribers`、`headSeq`、`lastEventAt`。

修法：源文件改成能被 Node 原生 `import()` 加载（用原生 `.trim()` 或默认导入 CJS）；另可考虑给 EventRuntime 注入 log，否则总线回退永远看不到。

*Category: bugfix*

---
*Captured: 2026-12-29*

## Related

_Add links to related pages._
