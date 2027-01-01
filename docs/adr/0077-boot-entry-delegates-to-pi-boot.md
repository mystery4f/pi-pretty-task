# 0077 — 启动壳改用 @mystery4f/pi-boot

## 状态

已接受（2027-01-02）

## 背景

- ADR-0072 在根目录 `boot.ts` 里自带 mtime 比较、esbuild 配置、`import.meta.url` 改写、时间戳命名和旧产物清理。
- 这套启动壳已抽成公共包 `@mystery4f/pi-boot`（0.1.0），本包不再维护一份重复实现；抽取任务见 issue #110 / #114。

## 决策

- `boot.ts` 只保留薄入口：从 `@mystery4f/pi-boot` 导入 `prepareBundle({ root, keep: 1 })`，动态 `import(bundleUrl)` 后调用默认导出 `extension(pi)`；`root` 用 `dirname(fileURLToPath(import.meta.url))` 求得，保持 jiti 下的解析行为。
- `@mystery4f/pi-boot` 以精确版本 `0.1.0` 放进 `dependencies`；移除本包直接的 `esbuild` 依赖，由该包自带 `esbuild`。
- 产物命名改为内容寻址的 `dist/pi-bundle.<32位hex>.js`，源码内容不变时复用，变化时重建；`keep: 1` 保持 `dist/` 只留一个 bundle。
- `.ts` 入口继续保留：jiti 转译 `.ts` 并通过 alias 解析打包产物里的 peer 外部依赖。
- 打包、缓存失效、原子写与清理细节全部由 `@mystery4f/pi-boot` 负责；ADR-0072 的实现部分由本 ADR 取代，历史决策保留。

## 后果

- 面板、README 与用户可见行为不变；改 `src/` 下次启动自动重建，未改源码直接复用。
- 干净安装只要装了本包的生产依赖，就自带 `@mystery4f/pi-boot` 与其 `esbuild`，不再依赖根包的 devDependencies。
- `test/integration/boot-cache.test.ts` 的产物匹配改为 `^pi-bundle\.[a-f0-9]{32}\.js$`；仍需验证改源码重建与二次加载复用。
- 文档索引页加 ADR-0077 行；ADR-0072 不再作为当前启动壳实现的描述。

## 补充 2027-01-02

- `@mystery4f/pi-boot` 的源码在 `mystery4f/m4f-pi-libs` 的 `packages/pi-boot`；`0.1.1` 已通过 CI OIDC Trusted Publisher 发布并带 provenance，本包仍固定 `0.1.0`，升级单独做。
- 共享库当前状态与后续步骤见 `m4f-pi-libs/docs/handoff-2027-01-02.md`。
