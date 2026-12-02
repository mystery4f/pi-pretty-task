---
type: source
title: "Observation: pi forwards a tool parameter's schema default to the provider unchanged"
tags:
  - pi
  - schema
  - default
  - tool-parameters
  - typebox
status: observation
created: 2026-12-02
updated: 2026-12-02
slug: obs-2026-12-02-pi-forwards-a-tool-parameter-s-schema-default-to-the-provide
relevance: high
observed_at: 2026-12-02T04:36:39.295Z
source_context: "pi-pretty-task issue #58: schema defaults"
---

# ⭐ Observation: pi forwards a tool parameter's schema default to the provider unchanged

pi 会把工具参数的 JSON-Schema `default` 原样转发给 provider，因此扩展可以在 typebox 里 `Type.Optional(Type.Number({ default: 50 }))` 而不必在描述里写 "Defaults to 50."。验证路径（pi-coding-agent 打包产物）：`registerTool` 只校验 parameters 是对象，原样存 `tool.parameters`；`convertTools` 的 `legacyInputSchema` 直接展开 `schema.properties`（即每个属性的全部关键字），只有顶层 `type/properties/required/additionalProperties/$schema/$defs/definitions` 被挑出来；typebox 序列化 `{type:"integer",description:"x",default:50}` 保留 default。第二次验证点：`getJsonSchemaToolParameters(tool, strict)` 在非 strict 分支直接返回 `tool.parameters`，strict 分支走 `makeStrictJsonSchema`。实测基线（pi-pretty-task #58，30 天 221 会话 25,476 次调用）：8 个带默认值的可选参数共 231 次调用，模型显式写出默认值只有 3 次（1%）、57 字符——所以"省输出 token"的动机在这份数据上很弱，真正的收益是默认值只有 schema 一个家。

*Relevance: high*
*Context: pi-pretty-task issue #58: schema defaults*
*Tags: pi schema default tool-parameters typebox*

---
*Observed: 2026-12-02T04:36:39.295Z*
