---
type: source
title: lockfile 里写死镜像地址会让 npm ci 每次重写整份文件
status: insight
category: devops
created: 2026-12-03
updated: 2026-12-03
slug: lockfile-mirror-resolved-urls
---

# lockfile 里写死镜像地址会让 npm ci 每次重写整份文件

## 现象

`npm ci` 跑完，`package-lock.json` 出现 898 行改动（225 条 `resolved` 行前后互换）。本机 `npm config get registry` 是镜像（本次是 `https://mirrors.cloud.tencent.com/npm/`），而仓库里提交的 lockfile 里那 225 条 `resolved` 指向的是另一个源，npm 按本机配置重写它们。

## 不能用的解法

把 `package-lock.json` 写进 `.gitignore`。CI 用 `npm ci`（`.github/workflows/verify.yml:32`、`publish.yml:33`），没有 lockfile 直接失败。

## 采用的解法

把 `resolved` 里的 225 条 URL 统一改成 `https://registry.npmjs.org/`，其余字段不动，`integrity` 仍然有效。之后 `rm -rf node_modules && npm ci` 不再改文件。

依据是 npm 的 `replace-registry-host` 配置，本机取值 `npmjs`：安装时 npm 会把 `registry.npmjs.org` 这个 host 替换成本机配的镜像，所以写公共源既能被镜像机正常安装，也不会被镜像机改写回镜像地址。

## 判断要点

lockfile 的 `resolved` 该写**公共源**，不是本机镜像：lockfile 是仓库产物，会被克隆到任意机器上。判断有没有这个病，一行就够：`grep -c '"resolved": "https://mirrors' package-lock.json`。

相关：[[sources/obs-2026-12-03-ci-250-process-exit]]

*Category: devops*

---
*Captured: 2026-12-03*

## Related

_Add links to related pages._
