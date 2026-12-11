---
type: concept
title: 依赖版本口径：本机必须等于 CI
aliases:
  - 本机与CI同版本
  - devDeps 精确版本
  - 依赖漂移
  - npm lock 漂移
recall_triggers:
  - 本地绿 CI 红
  - 依赖版本不一致
  - caret 范围
  - npm install --package-lock=false
  - 发布后 CI 失败
created: 2026-12-11
updated: 2026-12-11
---

# 依赖版本口径：本机必须等于 CI

一条判据：**本地绿不构成证据，除非本机装的版本与 CI 装的版本逐一相同。**

出处（pi-pretty-task，2026-12-11）：devDependencies 用 caret 范围，本机 `npm install --package-lock=false --no-save` 装到 registry 最新（`@earendil-works/pi-tui` 1.9.1），锁文件与 CI 是 1.5.2；两版 `render()` 返回类型相反，本地 tsc 绿、CI 红，坏版本已发 Release 又撤回。

## 规则

- devDependencies 一律写锁文件里的精确版本；新增依赖用 `npm i -D <pkg>@<exact>`，不许 caret/tilde。
- 绕过锁文件的本地安装（`--package-lock=false`）只在精确版本下安全。
- 比「编译过了没」更早的一步是「装了什么」：推送前比对已安装版本与锁文件。

## 落地

- `scripts/deps-check.mjs` + `npm run deps`，作为 `npm run verify` 的第一道门：精确版本、锁根与 package.json 一致、已安装等于锁定。
- 同类事故的预防原则：一个只在 CI 才能发现的差异，应该变成一道本地能跑的检查。

## Links

- [[sources/caret-devdeps-local-green-ci-red]]
