# 0072 — 启动壳 boot.mjs：源码变更才用 esbuild 打包

## 状态

已接受（2026-12-31）

## 背景

- pi 用 jiti 逐个编译扩展入口引到的 TypeScript 文件（jiti 2.7.0 无磁盘缓存），扩展加载又是串行的。本包 `src/` 有 121 个 `.ts` 文件，入口 `./src/index.ts` 每次启动要 ~5.2 秒；pi `--no-extensions` 只要 ~0.5 秒，启动慢的大头就在这类源码入口扩展上。
- 把 `pi.extensions` 指到 `./dist/index.js`（tsc 产物）能把整体启动压到 ~9 秒，但改完源码必须手动编译才生效，破坏「改源码、下次启动直接生效」，已否决。
- Node 24 原生类型剥离走不通：源码用 NodeNext 的 `./x.js` 写法引用 `.ts`，直接 import `src/index.ts` 报 `Cannot find module ...x.js`。
- 参考：pi-subagents 的 `scripts/build-package.mjs` 用 esbuild 打 `bundle/index.js` 并改发布版 `package.json` 入口，但只对 npm 发布生效，git 安装照样加载 TS 源码；别人家插件要么裸奔 TS 入口认慢，要么发布期编译。

## 决策

- 根目录加 `boot.mjs`，`package.json` 的 `pi.extensions` 改为 `["./boot.mjs"]`，`files` 数组补 `"boot.mjs"`；`esbuild` 进 devDependencies（`0.28.2`）。
- 每次加载 `boot.mjs` 先递归 `src/**/*.ts` 取最新 mtime，和 `dist/pi-bundle.js` 的 mtime 比：产物缺失或更旧就 esbuild 重打（`bundle: true`、`format: "esm"`、`platform: "node"`、`target: "node22"`、`packages: "external"`、`logLevel: "warning"`），否则跳过（重打 121 个文件约 30ms）；然后动态 `import()` 产物并调用其默认导出（`extension(pi)`）。
- esbuild 的 `onLoad` 插件把每个 `src/**/*.ts` 里的 `import.meta.url` 改写成 `new URL(<相对 dist 到该源文件的 posix 路径>, import.meta.url).href`，源码里的相对路径照旧解析到磁盘上的源文件。
- `dist/pi-bundle.js` 留在已 gitignore 的 `dist/`；`npm run build`（tsc → `dist/index.js`）不受影响；删掉 `dist/` 下次启动自动重建。
- 保持默认导出名 `extension` 与 `(pi, env = process.env)` 签名不变。

## Considered Options

- `pi.extensions` 指向 `./dist/index.js`（弃）：每次改源码都要手动 tsc，破坏源码优先。
- 依赖 Node 原生 TS 类型剥离（弃）：NodeNext `./x.js` 引用 `.ts` 直接失败。
- 打 CJS 产物走 `require()`（弃）：有依赖只暴露 ESM 出口，`require` 报 `ERR_PACKAGE_PATH_NOT_EXPORTED`。
- 每次启动无条件重打（弃）：白付 esbuild 启动开销；mtime 比较已足够。
- 盯包内所有文件（弃）：只打包 `src/**/*.ts`；改 json、skills、`package.json` 本来就不需要重打。

## 后果

- 本扩展加载从 ~5.2 秒降到 ~0.55 秒（单文件 ESM 产物 import 仍要 ~0.6 秒），pi 全量启动实测 9.2 秒（三次 9309/9244/9207ms）。
- 改 `src/` 下次启动直接生效、不用手动编译；`touch src/index.ts` 后下次启动产物 mtime 自己更新（已实测）。
- `boot.mjs` 不在 biome includes（`src/**`、`test/**`、`*.ts`、`*.json`、`scripts/**/*.mjs`）里，语法靠 `node --check` 或 `npm run load-check` 验证。
- `dist/` 里同时可能有 tsc 产物与打包产物；`npm run clean` 后首次启动会自己重建 bundle。
