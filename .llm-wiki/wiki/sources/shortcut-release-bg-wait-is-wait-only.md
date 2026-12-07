---
type: source
title: 快捷键放走 bg_wait 只中止等待，不搬任务
status: insight
category: architecture
created: 2026-12-07
updated: 2026-12-07
slug: shortcut-release-bg-wait-is-wait-only
---

# 快捷键放走 bg_wait 只中止等待，不搬任务

`shortcuts.release` 在 pi-pretty-task 现在覆盖三类「在等」的调用：前台命令、`pretty_task_bg_run wait:true`、以及 `pretty_task_bg_wait`。第三类最容易误解：`bg_wait` 本身不是任务，快捷键只做两件事——先发 steer 消息，再中止这次等待；它不生成新任务、不写 `origin:"foreground"`、不写 `detached`、不出现 `↪ moved to bg-…`，也不打开 ADR-0026 的 60 秒窗口。被等待的任务继续跑。

实现入口：`src/tasks/process/process-tasks.ts` 的 `registerWait` / `waitCount` / `releaseWait`，`src/tasks/process/tools.ts` 里 `pretty_task_bg_wait` 的本地 `AbortController` 与 `AbortSignal` 组合，`src/index.ts` 的 `letOneGo` 把三类等待合计后只放走一条。回执尾部固定一句 `The shortcut let this wait go; the tasks are still running.`。

真实会话验收：300 秒任务 `bg-igki7` 上发起 `pretty_task_bg_wait timeoutSeconds:300`，15.0 秒时回执 cancelled 且任务仍 running；会话第 1271 行回执、1272 行用户 steer 消息 `123 stop`，下一轮 LLM 先看到这条消息；没有新任务、没有 detach 卡片。单元测试在 `test/unit/release-message.test.ts`，覆盖发消息后放走、Esc 不放走、空白只放走。


*Category: architecture*

---
*Captured: 2026-12-07*

## Related

_Add links to related pages._
