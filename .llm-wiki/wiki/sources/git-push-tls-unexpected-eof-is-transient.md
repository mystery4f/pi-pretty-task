---
type: source
title: git push 报 TLS unexpected eof 是瞬时故障，等 10 秒重试即可
status: insight
category: devops
created: 2026-12-06
updated: 2026-12-06
slug: git-push-tls-unexpected-eof-is-transient
---

# git push 报 TLS unexpected eof 是瞬时故障，等 10 秒重试即可

2026-12-06 实测（本机 Arch，Git Bash，`git push` 到 github.com）：

- 同一条 `git push` 连续两次失败，报 `致命错误：无法访问 'https://github.com/…'：TLS connect error: error:0A000126:SSL routines::unexpected eof while reading`（exit 128），直连与走 `http://127.0.0.1:7890` 代理都一样。
- 同一时刻：`curl https://github.com/…` 直连超时（000），走代理也是 TLS connect error（000）；但 `git ls-remote --heads origin` 直连却成功——说明不是 GitHub 挂了，是这条连接偶发。
- 停 10 秒后重发同一条直连 `git push` 就成功（5 秒内完成）。

可执行口径：`TLS … unexpected eof while reading` 对 `git push` 是**瞬时故障**，不是配置错误；先原样重试（间隔 ~10 秒，共 2 次），别急着换代理或换 token。两次都失败时再看 `git ls-remote` 是否正常，正常就说明是写路径的抖动。`gh` 的同类 EOF 仍是另一回事（那要 `GODEBUG=http2client=0` 加代理）。


*Category: devops*

---
*Captured: 2026-12-06*

## Related

_Add links to related pages._
