---
type: source
title: 撤销发布同号重发：GitHub 可以，npm 的版本号永不放开
status: insight
category: devops
created: 2026-12-06
updated: 2026-12-06
slug: renaming-a-release-same-version-npm-burns-the-number
---

# 撤销发布同号重发：GitHub 可以，npm 的版本号永不放开

用户规则：某个版本刚发布就发现 bug，修好后**不要升版本号**，而是撤销这次发布（删 release 与 tag），用同一个版本号重新发。今天实际执行了一次（pi-pretty-task v1.9.0）。

但 npm 这一侧跟不上：一个版本号一旦发布就永久作废——再发同一号会被拒绝，unpublish 也不会把号放开（npm 文档原文：once package@version has been used, you can never use it again）。所以「同号重发」只在 Git 仓库侧成立：

- GitHub release / tag 可以删掉重建，指向修复后的提交；
- npm 侧只有在**包内容没变**时才算一致（纯测试或 CI 修复不改产物），此时不用重发；
- 一旦 `src/`、`skills/`、`docs/preview*` 变了，产物就不同，必须升 patch；
- 重新发布同一个号会跑出一个注定失败的 publish 任务，所以 `publish.yml` 里加了「registry 上已有该版本就跳过发布并给 notice」的守卫。

结论写法：撤 release + 同号重发是仓库侧的动作；版本号是否真的能重发，取决于 npm 上这个号的产物有没有变。


*Category: devops*

---
*Captured: 2026-12-06*

## Related

_Add links to related pages._
