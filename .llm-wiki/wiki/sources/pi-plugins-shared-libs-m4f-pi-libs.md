---
type: source
title: pi 插件共用库落在 m4f-pi-libs
status: insight
category: architecture
created: 2027-01-01
updated: 2027-01-01
slug: pi-plugins-shared-libs-m4f-pi-libs
---

# pi 插件共用库落在 m4f-pi-libs

pi-pretty-task 与 pi-dual-mem 已把跨插件基础设施收进独立仓库 `mystery4f/m4f-pi-libs`：启动壳包 `@mystery4f/pi-boot`，预览工具包 `@mystery4f/pi-preview`（目前只有 pi-pretty-task 使用）。

- 消费者 ADR：pi-pretty-task 的 `docs/adr/0077-boot-entry-delegates-to-pi-boot.md`、`docs/adr/0078-preview-pipeline-delegates-to-pi-preview.md`；pi-dual-mem 的 `docs/adr/0139-boot-entry-delegates-to-pi-boot.md`。
- 两个消费者当前把依赖固定在 `0.1.0`；共享库 `0.1.1` 已由 GitHub Actions OIDC Trusted Publisher 发布并带 SLSA provenance。共享库状态、Trusted Publisher 配置与下一步在 `m4f-pi-libs/docs/handoff-2027-01-02.md`。
- 写 pi 插件新功能前先查 `m4f-pi-libs` 有没有可复用实现；通用基础设施直接加进 libs，不在单个插件里复制。

*Category: architecture*

---
*Captured: 2027-01-01*

## Related

_Add links to related pages._
