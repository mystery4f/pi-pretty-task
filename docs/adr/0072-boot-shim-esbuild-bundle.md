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

## 修订 2027-01-01

`esbuild` 从 devDependencies 挪到 dependencies（仍为 `0.28.2`）。原决定在干净安装下不成立：npm 安装不会装依赖包的 devDependencies，pi 装 git 包也跑 `install --omit=dev --legacy-peer-deps`，而 `dist/pi-bundle.js` 被 gitignore、prepack 只跑 tsc，导致 `boot.mjs` 启动即报 `Cannot find module 'esbuild'`；`boot.mjs` 的打包逻辑、缓存失效查询和其余决定不变。代价是每个安装多带一份 esbuild（约 10MB）。

启动壳从 `boot.mjs` 改为 `boot.ts`（`pi.extensions` 指 `./boot.ts`，`files` 补 `"boot.ts"`），打包逻辑不变。原 `.mjs` 在干净安装下还有第二个断点：pi 的加载器用 jiti 并给 `@earendil-works/pi-coding-agent` 等 peer 包配了 alias，但 jiti 对 `.mjs` 走原生 import，不经过 alias，打包产物里 `packages: "external"` 留下的 peer 导入在干净环境报 `Cannot find package '@earendil-works/pi-coding-agent'`。`.ts` 入口由 jiti 转译，动态 `import()` 经过 alias，peer 依赖按 pi 自带模块解析；根目录 `boot.ts` 因此进入 biome includes，语法与类型由 `npm run lint` 检查。

第三处修订：缓存失效从 `?v=<mtime>` 查询串改为带时间戳的产物文件名 `dist/pi-bundle.<stamp>.js`，加载时导入该文件路径，重建后删除旧的 `pi-bundle*.js`，`dist/` 只留一个产物。原因：jiti 2.7.0 会把动态 `import()` 的 specifier 归一成文件路径并丢掉 query，同一路径换 query 仍拿回旧模块，`/reload` 吃旧代码；新文件名才能让 jiti 当新模块加载。
