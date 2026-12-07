---
type: source
title: CI 红在取整后的墙钟数字被写进断言
status: insight
category: testing
created: 2026-12-07
updated: 2026-12-07
slug: ci-red-on-rounded-wall-clock-in-message
---

# CI 红在取整后的墙钟数字被写进断言

## 现象

`verify (windows-latest)` 红：`test/integration/foreground-detach.test.ts` 的 `moves the command on the deadline and says the clock did it` 失败——

```
expected 'building the site\n\n↪ moved to bg-8w…' to contain 'held the front for 1s'
Received: ↪ moved to bg-8w4fh — it had held the front for 2s, so the foreground timeout moved it.
```

## 机理

`src/tasks/process/foreground.ts` 里 `afterSeconds: Math.round((this.now() - run.startedAt) / 1000)`。用例把 `FOREGROUND_TIMEOUT_ENV` 设成 `1`（真 1 秒），而 CI 负载下到达 deadline 时已经 1.5 秒以上，`Math.round` 给出 `2`，句子里的数字与断言里的 `1s` 不符。

## 判定

不是这次重构引入的回归——同一提交在本机连跑三次全绿，上午 `5ce7122` 的 CI 也是绿，属于慢机器上的必然偶发。真值不在数字上：这条用例要证明的是「没人按键时，句子说 timeout 而不是 ctrl+shift+b」。

## 修法

断言改成句子形状：`/it had held the front for \d+s, so the foreground timeout moved it/`；秒数仍由卡片字段把关（`card.afterSeconds >= 1`）。

## 可推广的规则

凡是 `Math.round`/`Math.floor` 化的真实耗时出现在文案里，用例只能断言「句子 + 触发器」，不能断言取整后的字面量；要精确数字就把时钟注入进去（同仓库 `detach-window.test.ts`、`foreground-run.test.ts` 用假时钟断言 `91s`/`120s` 正是这个做法）。

关联 [[sources/preview-images-drift-judged-by-text-not-pixels]]：同一轮里两起「本地绿、CI 红」都属于「环境量被写进断言」。

*Category: testing*

---
*Captured: 2026-12-07*

## Related

_Add links to related pages._
