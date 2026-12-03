---
type: source
title: "Observation: CI 偶发红测根因：测试脚本写完 250 行后立刻 process.exit 丢字节"
tags:
  - testing
  - ci
  - flake
  - node
  - process
status: observation
created: 2026-12-03
updated: 2026-12-03
slug: obs-2026-12-03-ci-250-process-exit
relevance: medium
observed_at: 2026-12-03T16:02:36.604Z
source_context: 修复 pi-pretty-task 在 ubuntu-latest 上的偶发 integration 失败
---

# 🔍 Observation: CI 偶发红测根因：测试脚本写完 250 行后立刻 process.exit 丢字节

test/integration/process-tasks.test.ts 的「reports empty output and truncates tails past 200 lines when the task ends」用例在 ubuntu-latest 上偶发失败：断言只收到 1.5 KiB 输出、无截断提示。根因是夹具 long-wait.js 在 250 行 process.stdout.write 之后立刻 process.exit(0)。Node 对管道写入是异步的，process.exit 会丢掉还在队列里的字节（官方文档明确列出 stdout/stderr 的 I/O 可能未完成）。修法是不调用 process.exit，让事件循环自然排空后再退出（自然退出码仍是 0）。已提交 d5069cf，verify 绿。

教训：任何测试夹具如果先写输出再立刻 process.exit，都可能偶发丢尾巴；只有一两条短输出的场景不受影响（本次其余夹具都是这种）。

*Relevance: medium*
*Context: 修复 pi-pretty-task 在 ubuntu-latest 上的偶发 integration 失败*
*Tags: testing ci flake node process*

---
*Observed: 2026-12-03T16:02:36.604Z*
