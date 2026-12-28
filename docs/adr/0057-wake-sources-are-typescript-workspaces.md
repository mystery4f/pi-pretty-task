# 0057 — 唤醒源改为 TypeScript 工作区：允许第三方依赖，reload 自动补配置并安装依赖

## 状态

已接受（2026-12-28）

本文部分取代 ADR-0056（零 import 的 `.mjs` 源契约与「不装第三方依赖」的前提）；事件 loop、去重、信任、presence 等其余决策不变。

## 背景

ADR-0056 把源规定为零 import 的 `.mjs` 文件，写不了 `import fetch from "node-fetch"` 之外的任何第三方 SDK，也没有类型提示；实际使用里邮件、PR 等源往往要引官方 SDK 或自己抽出的库。把源改成 `.ts` 并放进一个可装依赖的工作区，可以让 Node 直接加载（类型剥离），同时用生成的 `tsconfig.json` 让编辑器解析 `pi-pretty-task/wake-source` 类型。

## 决策

### 源文件与工作区

- 唤醒源扩展名从 `.mjs` 改为 `.ts`，两层目录不变：`<agentDir>/pretty-task/sources/*.ts` 与 `<project>/.pi/pretty-task/sources/*.ts`；不递归、`.ts` 之外不扫描。
- 每个工作区（用户级 `<agentDir>/pretty-task/`、项目级 `<project>/.pi/pretty-task/`）配套一个 `package.json` 与 `tsconfig.json`：
  - 缺失 `package.json` 时创建脚手架：`{ private: true, type: "module", devDependencies: { "@types/node": "^24.0.0" } }`，让 Node 按 ESM 加载 `.ts`。
  - 缺失 `tsconfig.json` 时创建带 `//` 标记的生成文件：`target: ES2022`、`module/moduleResolution: NodeNext`、`strict`、`noEmit`、`types: ["node"]`、`include: ["sources/**/*.ts"]`，并用 `paths` 把 `pi-pretty-task/wake-source` 指向插件里的 `src/sources/contract.ts`。
  - 用户已有的 `package.json` 或没有插件标记的 `tsconfig.json` 不覆盖；带标记的 `tsconfig.json` 在每次检查时按当前插件安装路径刷新（npm 安装与 git 安装目录不同）。
  - 这些文件的读写失败不影响源的加载，只跳过对应动作。
- `package.json` 的 `exports` 增加 `./wake-source` 子路径：`types` 指向 `dist/sources/contract.d.ts`，`import` 指向 `dist/sources/contract.js`。源作者写 `import type { WakeSourceContext, WakeSource } from "pi-pretty-task/wake-source"`；Node 在加载时剥离 type-only import，运行期不要求该子路径可解析。
- 源文件按 Node >= 22.19 的原生类型剥离加载，不引入打包器；只支持可擦除 TypeScript 语法（不接受 enum、namespace、参数属性、`import =`）。

### 依赖检查与自动安装

- `loadWakeSources` 在导入任何源之前依次检查用户级、项目级工作区：读取 `package.json` 的 `dependencies` / `devDependencies` / `optionalDependencies`，按包名排序后算声明哈希，写在 `node_modules/.pi-pretty-task-install-hash`。
- 默认脚手架（只有 `@types/node`）直接跳过，不让全新会话等网络；哈希未变且声明里的包（scoped 包同样支持）都能在 `node_modules` 下找到 `package.json` 时也不安装；首次看到已有依赖但没有 stamp 时只补写 stamp。
- 声明发生变化或有声明包缺失时运行 `npm install --no-audit --no-fund`：Windows 走 `process.env.ComSpec`（缺省 `cmd.exe`）+ `/d /s /c "npm ..."` 且 `windowsVerbatimArguments: true`，POSIX 直接 `execFile("npm", ...)`；120 秒超时，输出保留末尾 800 字。安装失败不算 reload 失败，只在日志或报告里给 warning，下次检查重试。
- `WakeSourcesSnapshot` 与 `SourceReloadReport` 新增 `dependencies` 数组；`formatDependencyResult` 生成 `Workspace dependencies installed: <dir>` 或 `Workspace dependencies install failed: <dir>: <detail>`，`/pretty-task-reload-sources` 把它附在报告里，失败时标为 warning。

### reload 时的配置检查

- `ensureWakeSourceWorkspace` 负责缺失 `package.json` 的创建与带标记 `tsconfig.json` 的创建/刷新，返回 `created` / `updated` 列表；`ensureScopeWakeSourceWorkspaces` 一次检查两个工作区。
- `/pretty-task-reload-sources` 在调用 `events.reload` 之前主动检查并报告 `Workspace config created: <file>` / `Workspace config updated: <file>`；`/reload` 与 `session_start` 走 `loadWakeSources`，同样先补配置并写日志。两条 reload 路径都会执行上面的依赖安装检查。

## Considered Options

- **保留零 import 的 `.mjs`（弃）**：第三方 SDK 用不了，类型提示缺失，编辑器还曾报错；改成 `.ts` 工作区并允许 npm 依赖。
- **插件内置打包器（弃）**：增加依赖与构建负担；Node 原生类型剥离已够用，限制为可擦除 TS 语法。
- **每次 reload 无条件执行 npm install（弃）**：慢且依赖网络；用声明哈希 stamp 加缺失检测按需安装。
- **覆盖用户的 `tsconfig.json` / `package.json`（弃）**：用户自己的编辑器配置和依赖声明不能被插件吞掉；只刷新带插件标记的文件。

## 后果

- 旧的 `.mjs` 唤醒源不再被发现，需要重命名并改成 `.ts`；随包技能和 README 同步更新。
- 依赖安装失败不挡住其他源加载；下次 reload 自动重试。
- 源作者可以使用工作区 `package.json` 声明的第三方包，编辑器通过生成的 `tsconfig.json` 获得 `pi-pretty-task/wake-source` 类型。
- 生成文件带标记的 `tsconfig.json` 每次检查都会按插件路径重写（路径变化时报告 updated），用户删除该文件即可自定义或停止刷新。

## 相关

- ADR-0056（部分被本文取代：零 import `.mjs` 契约）
- ADR-0046（重载交接）
