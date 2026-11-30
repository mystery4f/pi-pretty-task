---
type: source
title: "Observation: ADR-0028 描述消融：wait 规则三份副本收成 promptGuidelines 一份"
tags:
  - pi-pretty-task
  - ADR-0028
  - promptGuidelines
  - tool-description
  - cache
status: observation
created: 2026-11-30
updated: 2026-11-30
slug: obs-2026-11-30-adr-0028-wait-promptguidelines
relevance: high
observed_at: 2026-11-30T12:07:58.889Z
source_context: 处理用户要求「把部分内容抽取到提示词注入」：核对清单属实后，消融 bg 工具描述里的重复规则
---

# ⭐ Observation: ADR-0028 描述消融：wait 规则三份副本收成 promptGuidelines 一份

ADR-0028 原决定让「wait 四条件 + 600/+60 阈值」在三处各写一遍：RUN_CHOICE_GUIDELINES 第 2 条（src/tasks/process/tools.ts:67）、runDescription base 句（:448）、`wait` 参数描述（:134），外加 bg_wait 描述末句复述 WAIT_CHOICE_GUIDELINES。2026-11-30 消融后描述只留机制，规则单份在 promptGuidelines。

实测（node -e 导入 dist/tasks/process/tools.js 读 description.length）：bg_run 描述 629 → 430，bg_wait 483 → 331，wait 参数描述 878 → 669；test/unit/wait-guidance.test.ts 的 DESCRIPTION_LIMIT 从 900 收到 800，原「描述含 600 seconds」断言改为反向 not.toContain，新增参数描述同样反向钉住。

判据（node scripts/wait-stats.mjs --since 2026-11-28T07:41:30Z）：40 会话、196 次 run、wait: true 117（59.7%）、run→wait 相邻 16（8.2%）、deadlineContinues 6、逐轮缓存 97% 上下。剩余 16 次逐条核过（草稿脚本按 run 答复分类，全部 answer=started，无 moved-to-background）：全部是「不带 wait 起任务、紧跟 bg_wait」，14 次集中在 antvpn（8）/ ant-reverse（3）的构建/测试/打包/push 流水线，timeout 180–600s。这是规则遵从度余量，描述里三份重复在场时同样发生——措辞重复补不了，不是消融的回归。

ADR-0028 加了「修订 2026-11-30：描述消融，规则只留一份」段落，删掉原「工具描述同样只吃常量：runDescription 里那句写死」那句。README.md:151 同步说明 promptGuidelines 是唯一副本。

*Relevance: high*
*Context: 处理用户要求「把部分内容抽取到提示词注入」：核对清单属实后，消融 bg 工具描述里的重复规则*
*Tags: pi-pretty-task ADR-0028 promptGuidelines tool-description cache*

---
*Observed: 2026-11-30T12:07:58.889Z*
