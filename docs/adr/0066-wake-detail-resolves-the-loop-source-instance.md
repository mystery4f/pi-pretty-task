# 0066 wake_detail 按监听实例解析，多个实例用 loopId 区分

## 状态

已接受（2026-12-29）

### 问题

ADR-0058 的 `pretty_task_wake_detail` 原来只按 source id 取 `snapshot.loaded` 里的基础句柄。ADR-0059 的 loop params 与 ADR-0065 的源级 `.params.json` 会让同一个 source 有多个生效参数实例；基础句柄得到的是默认参数，与监听该 loop 实际的实例不一致。机器总线下 `fetchDetail` 不传 instance 时，总线也会因多个活动实例而拒绝。

### 决定

- `EventRuntime.fetchWakeDetail(scope, sourceId, key, loopId?)` 按活动 watch 的 `identity` 与 `source` 解析详情：
  - 未传 `loopId` 且该 source 只有一个活动 watch 时，用这个 watch 的实例。
  - 未传 `loopId` 且该 source 有多个活动 watch 时，明确报错并列出实例标签，要求传 `loopId`。
  - 传 `loopId` 时，取该 loop 的生效身份；监听中的匹配实例直接复用，未监听且参数与基础句柄不同的临时实例在 `finally` 里 `discard()`。
  - 没有任何活动 watch 时仍走基础句柄，兼容无参数源的旧行为。
- 机器总线路径把实例身份转成 `WakeBusInstanceRef`（含规范化 params）；没有身份时保留原来的无 instance 路径。
- `pretty_task_wake_detail` 新增可选 `loopId` 参数；README 工具表同步；工具描述仍受 `PROMPT_TEXT_LIMIT` 约束，不抬预算。

### 后果

详情返回的是监听该 loop 的实际实例，参数变化不再悄悄读回默认实例。多个 loop 共用同一个 source 且参数不同时，调用方必须指定 `loopId`；旧的无参数源调用方式与错误文案保持不变。
