# 0073 — 内置唤醒源：随包带的 GitHub 通知源

## 状态

已接受（2027-01-01）

## 背景

- ADR-0056 预留了内置源注册表（`BuiltinWakeSource` / `WakeSourcesLoadOptions.builtins`），但一直没有任何内置源；每个想接 GitHub 的使用者仍要自己写 `.ts` 源文件、处理 `gh` 认证、轮询和游标。
- 现在先随包带一个 GitHub 源。日常最通用的入口是 GitHub 通知：mention、review request、assign、issue/PR 评论、CI activity 和 security alert 都在 `/notifications` 一个接口里，不需要按仓库配置，也不需要额外的源文件。
- 现有内置源接缝只接受一个已经构造好的 `WakeSource` 对象，而 `watch()` 拿不到 `ctx`（`ctx.poll`、`ctx.state`、`ctx.log` 都不可用），所以它无法实现真正的轮询源。内置源必须和文件源一样，先拿到受控的 `ctx` 再创建源对象。

## 决策

### 内置源注册表形状

- `BuiltinWakeSource` 改为：

  ```ts
  export interface BuiltinWakeSource {
    readonly id: string;
    readonly factory: (ctx: WakeSourceContext) => WakeSource;
    readonly dir: string;
  }
  ```

  与文件源相同：工厂同步、工厂阶段禁止 I/O，副作用全部在 `watch()` 里；`id` 用于在面板、命令和重复 id 判定中定位，工厂返回的 `source.id` 必须与它一致。
- 加载时插件为每个内置源创建 `WakeSourceContextController`，用该 `ctx` 调工厂，再用现有 `checkSourceShape` 校验；工厂抛错或返回形状不合法只跳过这个内置源，不影响其他源。
- 内置源仍不读取 `<stem>.params.json`、不写 `.autostart.json`，也不支持 loop `params` 实例（`spawnInstance` 为空，和 ADR-0059 一致）：它们是代码里固定的零配置实例。以后要加配置能力，另写 ADR，不在这里顺手加。
- 内置源仍是最高优先级，永不 import、永不进入信任清单、没有文件 hash；`id` 冲突时用户级和项目级源照旧被跳过并通知。

### 首个内置源：`github`

- `id` 固定为 `github`；`describe` 说明它轮询 GitHub 通知、依赖已登录的 `gh` CLI。
- `watch()` 先跑一次检查，之后每 120 秒检查一次（常量，不新增设置键）。检查调用：

  ```text
  gh api --paginate --slurp "notifications?all=false&per_page=50"
  ```

  `--slurp` 返回的是分页数组，源按页拍平后解析。通知条目的 `id`、`reason`、`updated_at`、`repository.full_name`、`subject.title`、`subject.type`、`subject.url` 进入预览。
- 只处理未读通知。`reason` 为 `subscribed` 的条目不报（仓库关注产生的噪声），其余 reason 一律保留，GitHub 以后新增的 reason 不会漏。
- 事件 key 为 `github:notification:<id>:<updated_at>`：同一通知更新后 `updated_at` 变化，会作为新事件再报一次；同一通知未变化时 key 不变，靠源自己的游标和插件去重环两层挡住重复。
- 游标存在 `ctx.state`：`{ seen: { [id]: updated_at } }`，每轮只保留当前通知列表里的条目，按 `updated_at` 最新的 2000 条封顶。`ctx.state.get()` 为 `undefined` 的冷启动只记基线、不 emit；已有游标时，`id` 不存在或 `updated_at` 不同才 emit。这样不依赖本地时间，也不怕时钟偏差。
- `fetchDetail(key)` 解析 key 里的通知 `id`（必须是纯数字），调用 `gh api notifications/threads/<id>` 返回线程 JSON；key 不合法直接抛错，不拼命令参数。
- 预览只是外部文本：仓库名、reason、标题都可能带指令，但事件按现有规则作为不可信 payload 传入；`fetchDetail` 的结果仍由 `pretty_task_wake_detail` 的边界与长度限制包住。
- 认证完全交给 `gh` CLI：它自己读 `GH_TOKEN` / `GITHUB_TOKEN`、keyring 或 hosts 配置；插件不存 token、不读 `auth.json`，也不新增环境变量。`gh` 不存在、未登录或接口失败时，本次 tick 抛错，`ctx.poll` 走已有的失败退避并写日志，不反复弹通知；瞬时网络错误（TLS handshake timeout、连接重置等）先在源内重试 2 次（500ms/1500ms）后才算本次 tick 失败。
- `stop()` 只置停止标记；`ctx.poll` 的定时器由 `WakeSourceContextController` 在 stop/reload 时统一清理，源不自己建定时器。

### 接线

- 新增 `src/sources/builtin/github.ts`（源本身）和 `src/sources/builtin/index.ts`（`builtinWakeSources(agentDir)` 返回 `[github]`）。
- `EventRuntimeOptions` 增加 `builtins?: readonly BuiltinWakeSource[]`，构造时保存，并在每次 `loadWakeSources`（会话快照和 reload）时原样传入。
- `src/index.ts` 解析出 `agentDir` 后创建内置源数组，传给 `EventRuntime` 和 `registerSourceCommands`；`/pretty-task-test-source` 的 `--listen` 与只读视图于是也能看到和试用内置源。
- 内置源不参与 wake bus 的文件级共享（没有 `file`），即使 `wakeBus.enabled` 开启也走本会话本地 watch；不改变总线对文件源的任何语义。
- 不新增工具、不新增命令、不新增设置、不新增环境变量；`pretty_task_wake_sources` 的描述已经覆盖“每个发现的源”，内置源以 `layer: "builtin"` 出现在同一张表里。

## Considered Options

- 直接用 REST API 和 `GITHUB_TOKEN`（弃）：要求使用者先配 token；`gh` 已处理 keyring、hosts 和 token 轮换，源里再走一遍认证只会多一套凭据处理。
- 内置源支持 `params` 选仓库和 reason（弃）：会引入 `spawnInstance`、参数配置文件和面板实例概念；通知接口本来就不需要仓库参数，先按零配置做。
- 只轮询 review requested 的 PR（弃）：覆盖不到 mention、assign、评论和 CI activity；通知接口一把抓，事件里带 reason，模型自己判断。
- 保留静态 `source` 对象、给 `WakeSource` 加 `bindContext(ctx)`（弃）：把内部装配细节塞进公开契约，还会让每个内置源记得手动 bind；工厂形状与文件源一致，校验路径也能复用。
- 把内置源写到用户源目录（弃）：要么被信任闸门挡住，要么把包内代码复制成用户文件，升级和卸载都不干净。

## 后果

- 新装或升级后 `pretty_task_wake_sources` 会多出一条 `github`，不需要任何文件；第一次 `listen` 只建基线，之后按通知变化唤醒。
- 没装 `gh` 或未登录时源仍显示为 loaded，但 listen 的第一次检查会失败并进入退避日志；这是可诊断的失败，不会把整个扩展拖垮。
- 每 120 秒一次通知请求，远低于 GitHub 的常规限额；只要通知未读就一直占用，直到读掉或接口不再返回它。
- 以后新增内置源只需在 `builtinWakeSources(agentDir)` 里追加一个 `BuiltinWakeSource`，不改工具、设置或 UI。
- `BuiltinWakeSource` 的形状变化只影响包内代码和测试；用户源、项目源、trust、params 和 autostart 都不受影响。

## 实现者必须测试与文档化的清单

### 测试

- 内置源工厂：工厂拿到 `ctx` 后才能 `watch`；工厂阶段调用 `ctx.poll` / `ctx.state` 会抛错（沿用现有 factory guard）。
- 加载器：两个内置源同 id 时第一个胜出；内置源与用户/项目同 id 时内置胜出；工厂抛错只 skip 该内置源。
- GitHub 源：冷启动不 emit 并写基线；第二次检查只 emit 新通知；同 id 的 `updated_at` 变化再 emit；`subscribed` 不 emit；`fetchDetail` 只接受纯数字 id 并调用 `notifications/threads/<id>`；`gh` 失败让检查 reject。
- 接线：`EventRuntime` 把 `builtins` 传给 `loadWakeSources`；`registerSourceCommands` 能找到并 trial 内置源。
- 想要真实验证内置源时，需要真实 `gh` 登录（这不是单元测试的一部分）；冒烟只报告实际 `gh` 输出，不用假 runner 冒充。

### 文档

- `README.md`：事件循环一节补内置 `github` 源、依赖、无参数和首次基线行为。
- `GLOSSARY.md`：Wake source 词条补“内置源由包提供、使用受控 ctx、没有 params/侧车”。
- `skills/pretty-task-sources/SKILL.md`：加内置源一节，写清 `github` 的 id、用法、120 秒轮询、`subscribed` 过滤和 `gh` 认证前置。
- 文档索引（`.llm-wiki/wiki/syntheses/pi-pretty-task-文档索引.md`）加 ADR-0073 行。

## 相关

- [ADR-0056](0056-wake-sources-are-zero-import-factories.md)（内置源注册表、优先级、零 import 工厂）
- [ADR-0059](0059-per-loop-params-select-a-source-instance.md)（参数实例；内置源不提供）
- [ADR-0064](0064-machine-wide-wake-source-event-bus.md)（总线只管文件源）
