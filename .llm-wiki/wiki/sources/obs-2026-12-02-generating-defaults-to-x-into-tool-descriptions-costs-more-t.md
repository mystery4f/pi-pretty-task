---
type: source
title: 'Observation: Generating "Defaults to X" into tool descriptions costs more than it saves'
tags:
  - tool-text
  - prompt-cache
  - cost
  - tradeoff
  - schema-default
status: observation
created: 2026-12-02
updated: 2026-12-02
slug: obs-2026-12-02-generating-defaults-to-x-into-tool-descriptions-costs-more-t
relevance: high
observed_at: 2026-12-02T07:14:08.846Z
source_context: "pi-pretty-task #58 后续讨论：如何让模型不写默认值"
---

# ⭐ Observation: Generating "Defaults to X" into tool descriptions costs more than it saves

pi-pretty-task 决策（2026-12-02，用户提议「参数描述基于 schema 动态追加 默认值：xxx」后被数据否决）：该方案技术上可行——`withDefault(desc, value)` 从 schema 的 `default` 生成描述句，单一来源不漂移——但经济上不成立。成本：8 个参数 × 约 24 字符 ≈ 190 字符 ≈ 48 tokens，永久进入工具定义静态前缀；有 prompt 缓存时按缓存读价约 0.1×（每请求 4.8 token 当量），缓存失效（新会话首请求、压缩后 prompt 重组）按 1× 付满 48。收益：模型少写一次 `"lines": 50,` 省约 6 个输出 token，输出价约输入价 5 倍，折 30 token 当量。平衡点 = 每 6 次请求少写一次默认值。实测 `scripts/arg-stats.mjs` 30 天：221 会话 231 次调用，只写了 3 次（1%），按每会话数十次请求折算，离平衡点差两个数量级。结论：不做，除非先用计数器证明写出率涨到约 15%。同轮确立的上位判断：token 在模型生成请求那一刻就已花掉，插件只能在工具执行时看到参数，任何执行期拦截都退不回已花的 token；插件侧能真正阻止「写出默认值」的唯一硬机制是把参数从 schema 中删除（模型写不出来就不花），而那等于放弃该参数的能力。

*Relevance: high*
*Context: pi-pretty-task #58 后续讨论：如何让模型不写默认值*
*Tags: tool-text prompt-cache cost tradeoff schema-default*

---
*Observed: 2026-12-02T07:14:08.846Z*
