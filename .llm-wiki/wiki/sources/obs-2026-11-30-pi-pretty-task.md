---
type: source
title: "Observation: pi-pretty-task 全量测试在负载下抖动：进程树终止家族假失败"
tags:
  - pi-pretty-task
  - testing
  - flake
  - windows
status: observation
created: 2026-11-30
updated: 2026-11-30
slug: obs-2026-11-30-pi-pretty-task
relevance: medium
observed_at: 2026-11-30T13:34:44.772Z
source_context: "issue #56 收尾：分项提交前跑五门禁"
---

# 🔍 Observation: pi-pretty-task 全量测试在负载下抖动：进程树终止家族假失败

pi-pretty-task（本机路径 C:/Users/10781/.pi/agent/git/github.com/mystery4f/pi-pretty-task，上游 github.com/mystery4f/pi-pretty-task）：2026-11-30 `npm run test` 一次全量跑（5m19s）失败 9 条集成用例，分布在 7 个文件（bg-run-blocking、bg-run-templates、chain-tasks、cmd-loops、foreground-detach、process-stop、process-tasks），错误全是「进程树终止」家族：`expected 'tree-survived' to be 'stopped'` ×3、`expected 'running' to be 'killed'` ×1、30s/120s 测试超时、`timed out after 20000ms waiting for the task to finish`。当次 diff 完全不碰 spawn/kill。单独重跑这 7 个文件：6 个通过，只剩 bg-run-blocking「lets no call go while two are blocked」120s 超时；再单跑该文件 6/6 通过（22s）；随后一次干净的全量跑 52 文件 658 通过（236s，exit 0）。结论：Windows `taskkill /T` 在多文件并行、机器有别的负载时会慢到让 20s 等待超时，这是抖动不是回归。处理流程：全量红 → 先只重跑失败文件 → 仍红的再单文件跑 → 都绿就再跑一次干净全量取 exit 码；报告里如实写「一次负载抖动 + 干净全量绿」。注意 `npm run test` 包装命令末尾 `echo test_exit=$?` 会把任务 exit 变成 0，必须读日志里的 `test_exit=`，或直接 `exit $code`。

*Relevance: medium*
*Context: issue #56 收尾：分项提交前跑五门禁*
*Tags: pi-pretty-task testing flake windows*

---
*Observed: 2026-11-30T13:34:44.772Z*
