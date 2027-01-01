---
type: source
title: 发版前核对远端 tag，本地 clone 可能缺 tag
status: insight
category: devops
created: 2027-01-01
updated: 2027-01-01
slug: release-check-remote-tags-not-local
---

# 发版前核对远端 tag，本地 clone 可能缺 tag

本仓库的 git 安装环境里本地标签可能缺失：发版前 `git log v1.18.0..HEAD` 报“未知的版本或路径”，因为 `v1.18.0` 只在远端（`gh release list` 能看到、`git ls-remote --tags` 能查到）而本地没有 tag；按 `git tag --sort=-v:refname` 看最高也只有 `v1.17.3`。发版或算范围前先用 `gh release list` / `git ls-remote --tags origin` 核对远端标签，必要时 `git fetch --tags --force`；否则会用错起点甚至漏掉已经发布过的版本。新发 `v1.18.1` 时本地建 annotated tag、`git push origin v1.18.1`、再 `gh release create` 触发 `publish.yml`，最后用 `npm view pi-pretty-task version dist-tags` 和 `gh run view <id> --json jobs` 逐 job 核验。

*Category: devops*

---
*Captured: 2027-01-01*

## Related

_Add links to related pages._
