---
type: source
title: 空字符串 command 会压过 template 跑出假成功
status: insight
category: bugfix
created: 2026-11-30
updated: 2026-11-30
slug: empty-command-string-outranks-template
---

# 空字符串 command 会压过 template 跑出假成功

`pretty_task_bg_run` 的 `execute` 里是 `const command = params.command ?? template?.command;`，`??` 只拦 `null`/`undefined`。因此同时传 `template: "x"` 与 `command: ""` 时，空串照样赢过模板，任务启动、跑一个空命令、exit 0、零输出——记录读起来像「做完了」。

正确做法是在取模板之前先挡：`params.command` 存在、不是 undefined 且 trim 后为空时直接返回一句可读的拒绝（当前实现判断 `=== ""`，因为 zod schema 已要求非空字符串），说明两种合法形状：给 `command`，或给 `template`，任务不启动。测试覆盖两种形状（单独空串、模板 + 空串）并断言没有留下任务记录。

同类工具没有这个坑：循环的 `loop-tasks.ts` 先 `trim()` 再判空，空串等价于缺省，不会用空命令建记录。所以「哪个工具校验输入」的答案取决于它自己的取值方式，不能按工具家族类推。

开放项：`params.command === " "`（只有空格）仍会绕过守卫跑空命令；本轮只挡空字符串，是否收紧到 trim 未拍板。

关联：[[syntheses/pi-pretty-task-文档索引]]


*Category: bugfix*

---
*Captured: 2026-11-30*

## Related

_Add links to related pages._
