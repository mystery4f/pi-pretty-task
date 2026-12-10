---
type: source
title: 重载交接的真机验证方法：别边测边改 src
status: insight
category: pi-pretty-task
created: 2026-12-10
updated: 2026-12-10
slug: reload-handover-live-verification-method
---

# 重载交接的真机验证方法：别边测边改 src

pi-pretty-task 的 `/reload` 交接（ADR-0046）在真机上验证时踩了三坑，都验证了一遍：

- **别边测边改 `src/`**：交接靠「`src/` 全文件内容指纹」判断能不能接力，加载时算一次。为了加日志改一行 `index.ts`，前后两份代码就是「两份不同的代码」，`claim` 会按设计放手并打印 `found:false`，任务随即按重启修复标成 `interrupted`。三次假失败全由此而来。要观测就在加载前后都不动代码，或者先固定一个只写日志的版本、两次加载都用它。
- **链的步骤按设计不发通知**：根任务结束才有 `task-finished`；`after` 排队的步骤由链统一收尾，静默是对的。把步骤的沉默当成「通知丢了」会白查。
- **通知落盘有几秒延迟**：`sendNotice` 调 `pi.sendMessage(deliverAs:"steer")`，流式期间进队列，实测约 7 秒后才写进会话记录。早几百毫秒去 grep 就会误判。判据看 `~/.pi/agent/sessions/<项目>/<会话>.jsonl` 里 `custom_message` + `customType:"task-finished"` 的记录。
- 干净样本的时间线（2026-12-10，会话 `01a25dfc-4111-739c-a840-bdf087487c3a`）：09:31:48 `shutdown → release.begin{live:0} → released → parked`，09:31:57 `claim {found:true}`；换手后在跑任务仍 `running`（记录文件 mtime 停在重载前），开闸后 `completed`、排队格接上、链游标到 2。

参见 [[pi-pretty-task-交接重载不打断后台任务的设计待签字]]（已实施）。


*Category: pi-pretty-task*

---
*Captured: 2026-12-10*

## Related

_Add links to related pages._
