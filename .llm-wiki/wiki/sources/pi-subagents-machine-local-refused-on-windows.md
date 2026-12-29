---
type: source
title: pi-subagents machine:"local" 在 Windows 被拒
status: insight
category: gotcha
created: 2026-12-29
updated: 2026-12-29
slug: pi-subagents-machine-local-refused-on-windows
---

# pi-subagents machine:"local" 在 Windows 被拒

全局规则 `~/.pi/agent/context/always/engineering.md:8` 说 `options: { machine: "local" }` 会把子代理放进 Herdr Core 终端，但这台 Windows 上每次都被拒：`Machine 'local' runs the child in a Herdr, Herdr Core or Rex terminal, which is not supported on Windows.`（3 个 workflow 子任务全失败）。

不带 machine 的后台子代理能起，但只拿到 `contact_supervisor` 一个工具，因为子进程启动时带 `--no-extensions ... --extension bootstrap`（`pi-subagents` `src/runs/background/async-execution.ts:870`），pretty-task 之类的成员扩展没注入。要独立 pi 会话跑演示，改用 `hc run --bg ... pi`。

*Category: gotcha*

---
*Captured: 2026-12-29*

## Related

_Add links to related pages._
