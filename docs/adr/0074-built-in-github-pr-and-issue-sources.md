# 0074 — 内置唤醒源：GitHub PR 与 Issue 搜索源

## 状态

已接受（2027-01-01）

## 背景

- ADR-0073 的内置 `github` 源只读 `/notifications`：它覆盖 mention、review request、assign、评论和 CI activity，但一条通知只在“需要你注意”时出现。
- 用户还想知道 PR 和 Issue 本身的变化：自己开的 PR 被合了、自己的 Issue 被关了、别人在自己的 PR 上更新了。这些不一定产生通知，尤其当用户没有 watch 仓库时。
- 内置源按 ADR-0056 / ADR-0073 保持零配置、零 token、无 `params`；不能要求使用者先写仓库配置文件。

## 决策

### 两个独立的内置源

- 新增 `github-pr` 和 `github-issue` 两个内置源，分别轮询：

  ```text
  gh api "search/issues?q=is:pr+involves:@me&sort=updated&order=desc&per_page=100"
  gh api "search/issues?q=is:issue+involves:@me&sort=updated&order=desc&per_page=100"
  ```

- `involves:@me` 覆盖作者、assignee、review 请求、mention 和评论参与者；GitHub Search 会把 PR 和 Issue 分开返回，`is:pr` / `is:issue` 决定返回哪一类。
- 两个源各自独立，不与 `github` 通知源混在一起：想只收 PR 就只 listen `github-pr`，不会把 Issue 噪声带进来。

### 游标与事件

- 游标存在各自的 `ctx.state`：`{ seen: { "<owner>/<repo>#<number>": { updatedAt, state } } }`，最多保留最新的 2000 条。
- 冷启动只写基线，不 emit；已有游标时，条目首次出现、`updated_at` 变化或 `state` 变化才 emit。
- 事件 key：

  ```text
  github:pr:<owner>/<repo>#<number>:<updated_at>
  github:issue:<owner>/<repo>#<number>:<updated_at>
  ```

  key 带 `updated_at`，同一 PR/Issue 的新更新会再发一次；同一个更新不会重复。
- 预览 payload 只放短字段：`kind`、`repository`、`number`、`title`、`state`、`action`、`url`、`author`。`action` 由状态推导：首次出现为 `opened`；`closed` 且 PR 有 `merged_at` 为 `merged`；从 closed 回到 open 为 `reopened`；其余变化为 `updated`。
- `fetchDetail(key)`：PR 调 `repos/<owner>/<repo>/pulls/<number>`，Issue 调 `repos/<owner>/<repo>/issues/<number>`；key 里的 repo 必须匹配 `[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+`，number 必须是正整数，不拼 shell 参数。

### 轮询与失败

- 两个源都用 `ctx.poll(120_000, ...)`，第一次检查在 `watch()` 里立即执行，冷启动失败只记日志，不终止监听。
- `gh` 调用复用 ADR-0073 的 `runGhCli`：瞬时网络错误先重试 2 次（500ms/1500ms），之后才进入 `ctx.poll` 的失败退避。
- 每次最多取最新 100 条；`updated_at` 排序保证最新变化在前。两次轮询之间超过 100 条变化会漏掉靠后的旧条目，这是零配置搜索源的已知边界。

## Considered Options

- 把 PR/Issue 搜索塞进现有 `github` 通知源（弃）：一条通知和一条搜索结果是同一件事的两个 key，会出现重复唤醒；用户也无法只订阅 PR。
- 为每个仓库建立文件源（弃）：需要仓库配置和 token，违背内置源零配置；现有 `pretty-task-sources` 技能已经给了按仓库写的示例。
- 轮询 `/repos/<repo>/pulls` 和 `/repos/<repo>/issues`（弃）：必须先知道仓库；`involves:@me` 不需要配置，直接覆盖用户参与的 PR/Issue。
- `involves:@me` 只取 open（弃）：关闭和合并也是用户关心的结果，`state` 变化必须能触发。

## 后果

- `pretty_task_wake_sources` 会多出 `github-pr` 和 `github-issue` 两条内置源；不需要配置文件、不需要新 token。
- 三个 GitHub 源各自 120 秒轮询，最多 1.5 次请求/分钟，低于 GitHub Search 的认证限额。
- 同时 listen `github` 和 `github-pr` / `github-issue` 时，同一个 mention 可能收到两次唤醒（通知一次、搜索一次）；使用者按需要选择其中一个即可。
- 搜索源不读取 `subscribed`，因为 Search 没有通知 reason；它只按参与关系和更新时间判断。

## 实现者必须测试与文档化的清单

### 测试

- 两个源冷启动写基线、不发事件；第二次检查只发新增或更新条目；PR 合并/关闭的 action 推导正确。
- `fetchDetail` 对 PR 调 pulls、Issue 调 issues，非法 key 拒绝。
- `parseSearchItems` 接受 PR 和 Issue 混合结果，过滤没有仓库 URL 或 number 的条目。
- `builtinWakeSources` 返回 `github`、`github-pr`、`github-issue` 三个不同 id。

### 文档

- `README.md` 事件循环一节补 `github-pr` / `github-issue` 的用途、零配置和 `involves:@me` 语义。
- `GLOSSARY.md` 的 Wake source 词条补这三个内置源。
- `skills/pretty-task-sources/SKILL.md` 的内置源一节补两个新 id、查询范围和重复唤醒提醒。
- 文档索引页加 ADR-0074 行。

## 相关

- [ADR-0056](0056-wake-sources-are-zero-import-factories.md)（内置源注册表、优先级、零 import 工厂）
- [ADR-0073](0073-built-in-github-wake-source.md)（内置 GitHub 通知源、`gh` 认证与失败重试）
