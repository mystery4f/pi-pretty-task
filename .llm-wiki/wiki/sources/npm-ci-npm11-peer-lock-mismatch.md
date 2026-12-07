---
type: source
title: 本机 npm 11 的 npm ci 与 CI 的 npm 10 结果不同
status: insight
category: bugfix
created: 2026-12-07
updated: 2026-12-07
slug: npm-ci-npm11-peer-lock-mismatch
---

# 本机 npm 11 的 npm ci 与 CI 的 npm 10 结果不同

在 pi-pretty-task 上，本机 Node 24.22.0 / npm 11.19.1 执行 `npm ci` 会失败：

```
npm error `npm ci` can only install packages when your package.json and package-lock.json ... are in sync.
npm error Missing: vite@8.4.1 from lock file
```

同一提交的 CI（GitHub Actions `verify`，Node 22 / npm 10）是绿的；`package-lock.json` 里的 `node_modules/vite` 是 8.3.8，而 `npm install` 实际装了 8.4.1。结论：这是本机 npm 版本对 peer 的解析差异，不是代码坏。可行做法：

```bash
npm install --package-lock=false --no-save
```

实测 1m12s 成功，且不改 lockfile。不要为了消掉本机报错去重生成 `package-lock.json`，先看 CI 是否仍绿；本机闸门与 CI 的 Node/npm 固定到同一大版本更稳。

相关：[[sources/obs-2026-11-28-full-test-suite-flakes-at-6-workers-green-at-2]]。

*Category: bugfix*

---
*Captured: 2026-12-07*

## Related

_Add links to related pages._
