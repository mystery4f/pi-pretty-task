---
type: source
title: "Caret devDeps: local green, CI red, broken release"
status: insight
category: bugfix
created: 2026-12-11
updated: 2026-12-11
slug: caret-devdeps-local-green-ci-red
---

# Caret devDeps: local green, CI red, broken release

pi-pretty-task 2026-12-11 实测：`package.json` 的 devDependencies 用 caret（`^1.5.2`），本机 bootstrap 走 `npm install --package-lock=false --no-save`，于是本机装到 registry 最新（`@earendil-works/pi-tui` 1.9.1），而 `package-lock.json` 与 CI 是 1.5.2。两个版本的类型面相反：1.5.2 的 `Component.render` 返回可变 `string[]`，1.9.1 返回 `readonly string[]`。

后果链：
- 本地 `npm run check` 绿（按 1.9.1 编译，`readonly` 合法）。
- 推送并 `gh release create v1.15.1` 后，两个 OS 的 verify 与 publish 全红：`src/ui/card.ts(51,5): error TS2322: Type '(width: number) => readonly string[]' is not assignable to type '(width: number) => string[]'`。
- Release 与 tag 删除，按仓库规则改 patch 1.15.2 重发。

修复（已落地）：
- devDependencies 全部钉成锁文件里的精确版本（提交 `eafddbc`），留 `npm i -D <pkg>@<exact>` 的规矩。
- `scripts/deps-check.mjs` + `npm run deps` 作为 `npm run verify` 的第一道门：校验「每个 devDep 是精确版本」「锁根与 package.json 一致」「已安装版本等于锁定版本」；实测能报 `installed 1.9.1, locked 1.5.2` 并以 1 退出。
- `AGENTS.md` Verification 节写明 `--package-lock=false` 只在精确版本下成立。

教训：本地与 CI 的比较对象若不同（版本、类型面），本地绿不构成任何证据；要在推送前比对「装了什么」，而不是只比对「编译过了没」。

相关：[[concepts/依赖版本口径本机必须等于-ci]]

*Category: bugfix*

---
*Captured: 2026-12-11*

## Related

_Add links to related pages._
