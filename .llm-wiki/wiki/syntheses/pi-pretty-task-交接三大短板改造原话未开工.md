---
type: synthesis
title: pi-pretty-task 交接：三大短板改造原话（未开工）
aliases:
  - 三大短板原话
  - 工具收口 PTY 守护进程原话
recall_triggers:
  - 原话
  - 三大短板
  - 工具 schema 太多
  - PTY 接管
  - 守护进程接管
  - 等后续再弄
created: 2027-01-01
updated: 2027-01-01
---

# pi-pretty-task 交接：三大短板改造原话（未开工）

2027-01-02 用户要求先把原话记下来，之后再弄。**只记原话，未开工、未写 ADR、未开票。**

记录时的事实（核对过，供后续开工时少踩一步）：

- 当前实际是 **16 个工具**（`test/unit/tool-names.test.ts` 锁着名单），原话里写的 11 个是漏了事件循环与唤醒源那 5 个。
- 面板命令是 `/pretty-task-tasks`，不是 `/tasks`。
- `node scripts/tool-text.mjs` 实测提示词成本 17,998 / 18,000 字符，只剩 2 字符余量。
- 仓库 `main` 干净，HEAD `493445c`。

## 原话（用户 2027-01-02，逐字）

```text
开票：

你现在是 `pi-pretty-task`（Pi 编码代理的后台进程、定时循环与任务链扩展）的核心架构师。请针对当前版本的三个核心短板进行技术方案拆解，并输出一份可落地的迭代开发排期（Milestone & Sprint 计划）。

### 一、 待解决的三大核心短板
1. **工具定义（Tool Schema）过多导致上下文 Token 开销大**：
   - 现状：当前暴露了 `pretty_task_bg_*`（6个）和 `pretty_task_loop_*`（5个）共 11 个独立工具，挤压大模型上下文预算并增加工具路由误判率。
   - 目标：合并为高内聚的路由型工具（例如精简为 `pretty_task_process` 与 `pretty_task_loop` 2 个带 `action` 参数的统一工具，或支持通过 `pretty-task.json` 配置按需禁用 `loops` 模块工具注册），要求保持向后兼容与清晰的参数校验提示。
2. **缺乏交互式 PTY 终端接管能力**：
   - 现状：基于标准 `child_process` 管道，无法在后台运行并交互式接管 `vim`、`htop`、交互式 CLI 向导等全屏 TUI 程序。
   - 目标：引入可选的 PTY 后端（如 `node-pty` 或轻量降级方案），在 `/tasks` 面板新增快捷键（如 `t` / `Enter` 附着模式）支持全屏接管后台进程标准输入输出，并支持快捷键无损 detach 返回 Pi 界面。
3. **跨 Pi 会话/重载的真守护进程（Daemon）接管能力**：
   - 现状：进程生命周期强绑定当前 Pi Node 进程，执行 `/reload` 或意外退出后仅能查看历史落盘日志（`o` 键），无法恢复对存活子进程的状态监控与终止控制。
   - 目标：设计轻量级本地 Sidecar 守护进程（或基于 detached 进程 + 本地 Unix Domain Socket / Named Pipe 状态同步），确保 Pi 重启或 `/reload` 后能自动重连并恢复 `running` 状态、实时日志流及 `kill` 控制权（兼容 Windows 与 POSIX）。

### 二、 输出要求
请按以下结构输出技术评估与排期表：
1. **架构改动点与风险评估**：逐项说明文件结构调整、跨平台（Windows/macOS/Linux）兼容性风险及依赖引入影响。
2. **分阶段排期表（按 P0 / P1 / P2 优先级）**：拆解为具体 Task、预估人日（Man-days）、验收标准（Acceptance Criteria）及测试要点。
3. **首期（P0）最小可行性改动（MVP）建议**：明确第一步先动哪几个文件、如何确保不破坏现有的 `processes` / `loops` / `chains` 三标签面板与 `templates` 配置。
```

后续再来时，先读这一页，再读 `AGENTS.md`、`docs/scope-v1.md`。
