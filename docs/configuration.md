# 配置与上限

本文档说明当前的配置面：命令在哪个 shell 里跑、输出字节上限、`pretty_task_bg_run` 每次可以自带的运行超时/工作目录/环境变量，以及按名字复用的命令模板。上限与超时都以“终止原因”收尾，见 `GLOSSARY.md` 的 Process task 条目；shell 与解码的决定见 `docs/adr/0008-shell-choice-and-output-decoding.md`，默认 shell 与 `bash.exe` 的查找顺序见 `docs/adr/0022-bash-by-default-and-where-git-lives.md`。

## 命令在哪个 shell 里跑

`pretty_task_bg_run` 的 `command` 不是一条跨平台的“shell 脚本”，它交给当前平台选定的 shell。默认都是 bash——Windows 用 Git for Windows 的 `bash.exe`，POSIX 用 `/bin/bash`——可以整体换掉，也可以只换一次调用：

| 平台 | 默认 | 可选 |
|---|---|---|
| Windows | Git for Windows 的 `bash.exe -c "<command>"`，`bash.exe` 按下面的顺序找 | `cmd`、`bash` |
| POSIX | `/bin/bash -c "<command>"`（非登录 shell） | `inherit`、`bash`、`sh` |

语法要跟着 shell 走。bash 写 `for i in 1 2 3 4 5; do echo "tick $i"; sleep 2; done`，cmd 写 `for /L %i in (1,1,5) do @echo tick %i`。把 cmd 语法喂给默认的 bash 会得到 `syntax error near unexpected token '%i'`，把 bash 语法喂给设了 `PI_PRETTY_TASK_SHELL=cmd` 的 Windows 会得到 `此时不应有 i`——状态 `failed`、退出码不是 0，这不是任务失败，是命令写错了方言。

连接符尤其容易骗人：bash 里 `&` 是丢到后台，cmd 里 `&` 是顺序执行，同一条 `echo A & ping -n 11 127.0.0.1 >nul & echo B` 在 bash 下 A、B 立刻都打印、ping 还在后台跑，在 cmd 下约 10 秒后才打印 B。写 bash 时把顺序执行写成 `;` 或 `&&`，别指望 `&` 跨方言同义。

### 四个键

| 环境变量 | `pretty-task.json` (`settings.*`) | 平台 | 取值 | 默认 |
|---|---|---|---|---|
| `PI_PRETTY_TASK_SHELL` | `shell` | Windows | `cmd`、`bash` | `bash` |
| `PI_PRETTY_TASK_SHELL_PATH` | `shellPath` | Windows | 绝对路径，给同层点名的 `shell` 用 | 无（`cmd` 取 `ComSpec`，`bash` 按下面的顺序找） |
| `PI_PRETTY_TASK_POSIX_SHELL` | `posixShell` | POSIX | `inherit`、`bash`、`sh` | `bash` |
| `PI_PRETTY_TASK_POSIX_SHELL_PATH` | `posixShellPath` | POSIX | 绝对路径，且必须是可执行文件 | 无（先找 `/bin/<name>`，再找 PATH） |
Windows 上的 `bash.exe` 按这个顺序找，第一个存在的就用：pi 从 Git Bash 里启动时，用它那份 Git 的 `bin\bash.exe`（看 `EXEPATH` 和 `SHELL`）；否则看 `where git` 报告的每个 `git.exe` 旁边的 `<Git>\bin\bash.exe`；否则看注册表 `HKLM`、`HKCU` 下 `SOFTWARE\GitForWindows` 的 `InstallPath`；否则看 `%ProgramFiles%\Git`、`%ProgramFiles(x86)%\Git`、`%LOCALAPPDATA%\Programs\Git`；最后才在 PATH 上找 `bash.exe`、`bash.com`。只用 `bin\bash.exe`，不用 `usr\bin\bash.exe`：前者自己会把 `mingw64\bin` 和 `usr\bin` 放进 PATH，后者不会，`git`、`grep` 这些命令就找不到。

Windows 上退回 cmd（没装 Git for Windows 的机器必须这样写，否则加载时报下面那条找不到 bash 的错）：

```
set PI_PRETTY_TASK_SHELL=cmd
```

自动找到的 bash 不合意时（比如机器上装了好几份 Git），用单独的键点一个路径（两个键成对出现，只给路径不给 shell 是错误）：

```
set PI_PRETTY_TASK_SHELL=bash
set PI_PRETTY_TASK_SHELL_PATH=D:\Git\bin\bash.exe
```

POSIX 上跟登录 shell 走（`$SHELL` 为空时用 `/bin/sh`），或者干脆钉死一个 sh：

```
export PI_PRETTY_TASK_POSIX_SHELL=inherit
```

```
export PI_PRETTY_TASK_POSIX_SHELL=sh
```

取值在扩展加载时校验一次，错误信息带上键名、收到的值和可选项，例如：

```
PI_PRETTY_TASK_SHELL does not accept "zsh"; on win32 it is one of: cmd, bash
PI_PRETTY_TASK_POSIX_SHELL_PATH is set without PI_PRETTY_TASK_POSIX_SHELL; it only supplies the path of the shell that key names
```
PI_PRETTY_TASK_SHELL=bash (the default on Windows) needs bash.exe; searched the Git Bash pi was started from [nothing]; bash beside the git on PATH [nothing]; Git for Windows as registered [nothing]; the usual install directories [nothing]; PATH [bash.exe and bash.com in PATH "C:\Windows\system32"]; set PI_PRETTY_TASK_SHELL=cmd to keep cmd.exe, or PI_PRETTY_TASK_SHELL_PATH to the bash.exe to use

**不做静默兜底**：找不到 bash 就加载失败并说明搜过哪里，而不是悄悄退回 cmd——退回会让一条 bash 命令在 cmd 里跑，报错却指向另一件事。默认既然是 bash，一台没装 Git for Windows 的 Windows 机器要在 `.env` 里写 `PI_PRETTY_TASK_SHELL=cmd`，错误信息也会这样指路。平台之外的键同样是错误（在 Windows 上设 `PI_PRETTY_TASK_POSIX_SHELL` 没人读，就当配置错误报出来）。

### 只换一次调用

`pretty_task_bg_run` 的 `shell` 取 `default`、`cmd`、`bash`、`sh`：`default`（不给也一样）跟随上面的配置，其余取值直接点名一个 shell。平台不支持的取值当场拒绝，信息列出该平台允许的取值，任务不会创建：

```
shell "sh" is not available on win32; use one of: default, cmd, bash
```

`inherit` 不在 `pretty_task_bg_run` 的取值里——它是“跟随平台默认”的配置意图，一次调用则应该点名具体 shell。

### 编码

输出按字节原样落盘，不做转码；读回来的时候才解码，顺序是：先严格按 UTF-8，能解就是它；解不了且开头是续字节（读到的尾巴切在字符中间）就去掉最多 3 个续字节再试；仍然解不了时，Windows 按 GB18030（GBK 的超集，中文控制台的代码页）解码，POSIX 保持 UTF-8 有损解码（丢掉坏字节、留下 `�`）。POSIX 不猜老代码页：那里非法 UTF-8 更可能是二进制而不是 GBK。

所以 Windows 上 `ping` 之类按代码页写中文的控制台程序，中文能读回来；要 UTF-8 仍然可以 `chcp 65001` 或让命令自己输出 UTF-8。

## 输出字节上限

| 项 | 值 |
|---|---|
| 环境变量 | `PI_PRETTY_TASK_OUTPUT_CAP_BYTES` |
| 配置文件字段 | `settings.outputCapBytes` |
| 默认值 | `20971520`（20 MiB） |
| 合法值 | 大于 0 的安全整数（字节数） |
一个 process task 的输出文件最多写入这么多字节。跨过上限的那个 chunk 会先按剩余空间截断写入，之后到达的 chunk 直接丢弃——文件精确停在上限，超出的内容不会落盘。与此同时，任务按与 `pretty_task_bg_kill` 完全相同的路径终止：先礼后兵，整棵进程树一起处理。任务最终状态为 `killed`，终止原因为 `output_cap`，`pretty_task_bg_status` 与 `pretty_task_bg_logs` 都会显示 `kill reason: output_cap`。

恰好写满上限而没有丢弃任何字节的任务不算超限，照常记 `completed`。

### 非法值

启动时解析一次，解析失败就让扩展加载失败，错误信息带上键名、接受的形状和实际收到的值，例如：

```
PI_PRETTY_TASK_OUTPUT_CAP_BYTES must be a positive whole number of bytes; received "lots"
```

pi 会把这条信息报告为 “Failed to load extension: …”。**不做静默纠正**：`Number("lots")` 得到 `NaN`，而任何字节数与 `NaN` 比较都是 `false`，上限会永远看起来“已到达”，每个任务在第一个字节就被杀掉。上游正是这个缺陷，这里在入口处拦住。

## 运行超时

`pretty_task_bg_run` 接受可选的 `timeoutSeconds`：正数秒，最多 `2147483.647`（`setTimeout` 能计量的最长延迟，超过会被 Node 折成 1ms，等于立刻超时）。到点后走同一个 `stop` 路径，状态 `killed`，终止原因 `timeout`，`pretty_task_bg_status` 与 `pretty_task_bg_logs` 同样显示 `kill reason: timeout`。非法值（`0`、负数、`NaN`、`Infinity`）在启动进程之前就被拒绝，任务不会创建。

**没有默认超时。** v0.1 的验收要求一条 10 分钟的长任务不被杀掉，默认超时与这条验收直接冲突；需要上限的调用方自己给出秒数。
## 同时运行的任务上限

| 项 | 值 |
|---|---|
| 环境变量 | `PI_PRETTY_TASK_MAX_RUNNING_TASKS` |
| 配置文件字段 | `settings.maxRunningTasks` |
| 默认值 | `20` |
| 合法值 | 大于 0 的安全整数（任务数） |
`docs/scope-v1.md` 承诺每个会话同时最多 20 个 running 的 process task，这个键就是那条上限。计数只数记录：一个会话里状态为 `running` 的 process 记录，子任务也算——`pretty_task_bg_run` 的 child、cmd loop 的一次 fire（父任务是一条 loop）、chain 的一个 step（父任务是一条 chain）都是 process 记录，所以它们共享同一个上限（ADR-0014）。loop 的上限（50）数的是调度，不是进程，两者互不抵消。

三处入口都要过这道门：

- `pretty_task_bg_run` 在创建记录**之前**被拒绝，错误信息就是这条上限，工具再补一句 `The task was not started.`，所以拒绝不会留下一条说不清来历的记录。
- 一次 fire 被拒绝时，fires 历史里那一条记为 `failed`，`error` 是这条上限，并计入连续失败次数；它不会停在 `pending`。
- 一个 chain step 拿不到名额时，这个 step 记为 `failed`、原因写在它的 `error` 里，chain 随这个 step 结束为 `failed`，原因引用这个 step，后面的 step 记为 `skipped`。

拒绝信息同时给出上限和这个键名：`This session already has 20 running process tasks; the limit is 20 (PI_PRETTY_TASK_MAX_RUNNING_TASKS). Stop one with pretty_task_bg_kill before starting another.` 一条 fire 和一条 step 都在看不见的地方失败，用户读到的就是这条记录，所以它必须自己说清楚是谁拦的、怎么放开。

`0`、负数、小数与拼错的值在加载时被拒绝（与其他键同样的报错形状），不会等到第一次 `pretty_task_bg_run` 才暴露：把上限读成 `NaN` 会让比较永远成立，所有任务在开始时就被拒绝，而用户完全看不出是哪个键造成的。

## 终端通知

| 项 | 值 |
|---|---|
| 环境变量 | `PI_PRETTY_TASK_NOTIFY` |
| 配置文件字段 | `settings.notify` |
| 默认值 | `on` |
| 合法值 | `on`、`off` |
task 结束时向终端的 stdout 写一条 OSC 9 转义：

```
ESC ] 9 ; <任务名> <结束状态> BEL
```

例如 `nightly build` 正常结束写出的字节是 `\u001b]9;nightly build completed\u0007`。只有 `completed`、`failed`、`killed`、`interrupted` 这四个结束状态会写；还在跑或暂停的 task 一条也不写；`PI_PRETTY_TASK_NOTIFY=off` 时同样一条也不写。一个 task 结束恰好写一条。

**“只在没聚焦时通知”做不到。** 终端是否在前台、有没有被别的窗口挡住，从扩展这一侧都观察不到：没有 API，没有可靠的转义查询，也不该去问。所以规则与 issue #15 一致——总是写，由终端自己决定怎么处理。

终端的处理方式：

- 支持通知的终端（iTerm2、Windows Terminal、WezTerm、kitty、Ghostty 等）会弹一条系统通知，里面的任务名与状态就是这条字符串带来的。
- 不认识 OSC 9 的终端按终端规范丢弃这条字符串：既不显示，也不会把字节打印到屏幕上。这就是“不支持通知的终端不被打扰”的全部代价——什么都没有发生。
- 一条转义被限制在 200 字节以内：任务名会被截断，结束状态永远完整。名字里的控制字节（包括 ESC 与 BEL）先被换成空格，否则一个 BEL 会提前结束字符串、一个 ESC 会开始第二条转义；连续空白折成一个空格；清洗后为空时用 `task`。中文名原样保留。

只在有 UI 的会话里写：`ctx.hasUI` 为真的会话才可能写，headless 与 `print`、`json` 模式一条也不写。默认写入点还要求 `process.stdout.isTTY === true`，所以 `pi | tee` 这类把 stdout 接进管道的运行不会往管道里混进转义字节。

没有外部进程，也没有新依赖：字节就是全部机制。会话里的完成通知照旧发送，终端转义只是额外的一层——终端不响应时信息也不会丢。
## 旧会话清理

| 项 | 值 |
|---|---|
| 环境变量 | `PI_PRETTY_TASK_RETENTION_DAYS` |
| 配置文件字段 | `settings.retentionDays` |
| 默认值 | `7` |
| 合法值 | 大于 0 的安全整数（天数） |
一个会话的记录文件与它的全部输出文件住在同一个目录里：`<项目根>/.pi/tasks/<会话 id>/`，其中 `tasks.json` 是记录、`<任务 id>.output` 是每个 process task 的输出。所以“旧”是目录的属性——目录的修改时间在这些文件每次落盘时都会前移——清理一个旧会话就是删掉这一个目录：记录和输出一起消失，不留半份。

目录不是会话一开始就建的：只有这个会话真的写进第一条记录时（启动第一个 process task 时，它的输出文件也落在同一个目录里）才创建。只开一个会话、什么都没跑，就不留空目录——读记录与清理都按“目录不存在”这件事处理，不依赖它先存在。

目录住着的任何一个 task 还没结束（`running`、`paused`、`interrupted`），或者它是一条还会继续触发的 loop，整个目录都留下；当前会话自己的目录无论多旧都留下。记录文件读不出来（坏 JSON、本版本不认识的形状）时同样留下并报告，不猜——保留一个目录只花磁盘，删掉一个活着的目录花的是用户的历史。清理之后那个任务 id 就空出来了，后来的任务可以再用它。

**输出文件先一步不在了也不要紧。** 统计字节时文件在就计入、不在就贡献 0，一条记录不会因为输出文件已丢失而被永久保留：目录照常删除，字节数按实际剩下的算。

一次清理删掉了东西，就在 stderr 上说一次，不逐个文件列举：

```
pi-pretty-task: pruned 3 sessions, 1.4 MiB
```

读不了或删不掉的目录各占一行（`kept <目录名>: …`），清理继续进行，扩展不会被它挡住：

```
pi-pretty-task: kept 7f3c1a9e: its records could not be read
```

清理**只在会话开始时跑一次**，没有定时器。代价与目录数量成正比而不是与文件数量成正比：只对超过窗口的目录才去读记录、统计字节，其余每个目录只花一次 `stat`，所以 `.pi/tasks` 里堆了很多会话也不会拖慢第一次工具调用。

### 非法值

与输出上限一样，启动时解析一次，解析失败就让扩展加载失败：

```
PI_PRETTY_TASK_RETENTION_DAYS must be a positive whole number of days; received "1.5"
```

`0`、负数、小数、`week` 这类拼写都拒绝：`0` 会在每次会话开始时把除当前会话外的历史全部删掉，小数和拼写错误则更可能是笔误。**不做静默纠正**——一个悄悄变成 `NaN` 的窗口会让每次比较都是 `false`，看起来像“永远不清理”，用户却以为自己设了。

## 每次调用的目录与环境变量

`pretty_task_bg_run` 每次调用可以自带 `cwd` 和 `env`，只影响这次派生出来的子进程：

| 参数 | 形状 | 作用 |
|---|---|---|
| `cwd` | string | 命令在哪个目录里跑 |
| `env` | `{ [名字]: string }` | 只给这个子进程的环境变量 |

`cwd` 按会话工作目录解析：相对路径拼在会话目录后面，绝对路径原样使用，没给就用会话目录。最终使用的绝对路径写进任务记录，面板与 `pretty_task_bg_status` 都显示它，之后不再重新解析。目录必须存在且确实是目录，否则在创建任务记录之前就拒绝，错误信息带上解析后的路径，例如：

```
Working directory /work/project/no-such-dir does not exist. The task was not started.
```

`env` 合并到扩展自身的 `process.env` 之上，只作用于这个子进程；空字符串也是值，可以把变量清空。`undefined` 或非字符串会被 schema 拒绝。**`env` 不落盘**：名字和值都不写进 `.pi/tasks/<session>/tasks.json`，也没有任何工具会把值打印出来——文件里的记录不是存放 token 的地方，而进程启动时已经拿到了它。

## 命名模板
`pretty_task_bg_run` 可以把一组常用参数写成模板，用一个名字代替整条命令。模板来自两个 `pretty-task.json`：项目文件优先，同名模板整个由项目文件覆盖；只写在 agent 文件里的名字照样可用。

| 位置 | 路径 |
|---|---|
| 项目 | `<项目根>/.pi/pretty-task.json` |
| agent 设置目录 | `$PI_CODING_AGENT_DIR/pretty-task.json`（默认 `~/.pi/agent/pretty-task.json`） |
形状：
```
{
  "templates": {
    "test": { "command": "npm test -- --run", "cwd": "packages/app", "timeoutSeconds": 600 }
  }
}
```
调用时只给模板名，命令、目录和超时都来自模板：
```
pretty_task_bg_run({ "template": "test" })
```
模板字段与 `pretty_task_bg_run` 的同名参数含义相同：`cwd` 仍按会话目录解析，`timeoutSeconds` 仍受上面的上限约束。调用里显式给出的 `command`、`cwd`、`timeoutSeconds` 优先于模板，模板不会悄悄盖掉它们。模板不携带 `env`，需要环境变量的调用自己传。
名字不存在时任务不会创建，错误信息列出当前已知的名字：
```
Unknown template "tset". Known templates: "lint", "test". The task was not started. The names above are captured at load; every call re-reads the files, so a template added or changed since applies without /reload.
```
模板文件在**每次 `pretty_task_bg_run` 调用时重读**（两层合并，project 覆盖 agent），会话进行中改文件，下一次调用就能解析到新名字、新命令，不需要 `/reload`（ADR-0029 修订）。`pretty_task_bg_run` 的**工具描述**仍是加载时的快照：描述属于提示词前缀，内容没变则逐字节相同，重载不花钱；改了文件，下次加载的描述文字才变，那一段缓存重付一次。文件改坏时回落到加载时的快照，问题只报一次 stderr，不会让工具消失。增删流程与校验步骤见插件自带的 `skills/pretty-task-templates/SKILL.md`。
任一文件解析失败只影响该文件：错误写到 stderr，带上文件路径和具体位置（例如 `invalid JSON (...)`、`template "test".command must be a non-empty string`），扩展继续加载，另一个文件里的模板照常可用。

## 前台命令改道

默认关闭。打开后，本扩展用同名 `registerTool` 覆盖内置 `bash`、并接管 `!` 命令，命令由本扩展 spawn——只有自己 spawn 的进程才有句柄可接管（[ADR-0020](adr/0020-foreground-command-detaches-to-a-task.md)）。`powershell` 工具也由本扩展注册，但它跑的是 pi 自带的 PowerShell 操作（有 `pwsh` 用 `pwsh`，否则用 Windows PowerShell），不经过本扩展的进程，没有下面的改道；`defaultTools` 里没开 `powershell` 的会话只有这一个来源。之后两种触发器能把一条正在前台跑的命令改道成 Process task：

| 环境变量 | 配置文件字段 (`settings.*`) | 取值 | 默认 | 说明 |
|---|---|---|---|---|
| `PI_PRETTY_TASK_ADOPT_FOREGROUND` | `adoptForeground` | `on`、`off` | `off` | 覆盖内置 shell 工具并接管 `!` 命令 |
| `PI_PRETTY_TASK_FOREGROUND_TIMEOUT` | `foregroundTimeoutSeconds` | 正整数秒（上限 2147483），或 `0` | `0` | 前台命令跑到该秒数自动改道；`0` 为关 |
快捷键（默认 `ctrl+shift+b`，可改，见下面的「快捷键」一节）只对唯一一条「在等」的命令生效，前台命令与阻塞调用（`pretty_task_bg_run` 带 `wait: true`，见 [ADR-0025](adr/0025-blocking-run-waits-inside-the-call.md)）合起来数：恰好一条才动手，两条以上只给一条提示。按键与改道开关无关——关闭覆盖的项目里它也注册，只是那时它只放走阻塞调用。改道的命令不重跑、不换 PID，输出继续写到 `.pi/tasks/` 下的任务文件；它计入同时运行的任务上限，撞上限时改道失败、命令留在前台继续跑。`PI_PRETTY_TASK_FOREGROUND_TIMEOUT` 与内置 `timeout` 参数是两件事：前者「放它走」，后者「到点就杀」，Esc 仍是杀。
编辑器只在恰好一条在等时打开。写的话作为一条 steer 用户消息：streaming（前台命令或 `wait: true` 正占着这一轮）先投递、最多等 100ms 让 `hasPendingMessages()` 变真，再放走；idle（典型是 `!` 命令）先放走、再投递，否则 pi 走不到下一次 LLM 调用。Esc 取消整次按键，留空只放走；消息不写进卡片或工具结果。详见 [ADR-0040](adr/0040-release-carries-a-steering-message.md)。

改道发生时，两个读者各得一句话，两句话都写明**是谁**结束了这次等待——按键、到点，还是会话在退出。模型唯一的渠道是那次工具调用的返回，形状是 `↪ moved to <id> — <原因>。Still running in the background. Follow: … · Stop: …`，拿到它说明命令还在跑、不是失败；用户那边得到一张会话卡片（`pi.appendEntry` + `registerEntryRenderer`），带底色的标题行（记录 id 与 `held 40.0s`）、一个空行、同一条原因从句，以及 `follow` / `stop` 两行命令，内边距和底色由渲染器自己建的 `Box` 给。卡片随会话落盘，重载后照样画出来，而且**不进模型上下文**——工具返回已经说过同样的事实，再发一条消息就是重复一遍。随后状态行立刻重画。反过来，没有前台命令、并行不止一条、撞上任务上限这三种情况只提示用户，模型那边看到的是命令照旧在前台跑完——没有人请求改道，也就没有什么要对模型说。被 `wait: true` 放走的那一条拿到的是同一张卡：它没有 runner，卡由快捷键处理器自己落，原因从句同样是按键，工具返回同样以那句 `↪ moved to …` 收尾。

阻塞调用自己的边界在 [ADR-0027](adr/0027-waitseconds-bounds-the-blocking-call.md) 与 [ADR-0045](adr/0045-a-blocking-run-has-a-default-bound.md)：`pretty_task_bg_run` 的可选 `waitSeconds`（1–600 秒）到点只结束这次等待，任务不动、不画卡，回执写 `this call's waitSeconds deadline passed and the task was not touched`；不写 `waitSeconds` 时缺省 120 秒（ADR-0045）。四条出口 `stop` 依次取 `ended` / `aborted` / `deadline` / `released`，四句话互不借用；上限与 `pretty_task_bg_wait` 共用 `MAX_WAIT_SECONDS`，所以环境变量表里没有新键。

## 快捷键

两个键都在 `pretty-task.json` 的 `"settings"` 里，按点分路径写在 `"shortcuts"` 下面，没有环境变量——十个 `PI_PRETTY_TASK_*` 已冻结，新项只进 JSON（[ADR-0037](adr/0037-the-two-shortcut-keys-become-settings.md)、[ADR-0039](adr/0039-settings-are-dotted-paths-grouped-and-recorded-by-press.md)）。旧的扁平写法 `tasksShortcut` / `releaseShortcut` 不再接受，加载会失败并指出要改的那一行。

| 项 | `settings.shortcuts.tasks` | `settings.shortcuts.release` |
|---|---|---|
| 作用 | 打开 `/pretty-task-tasks` 面板（状态行广告的那个键） | 先写一段话，再放走唯一一条在等的命令：前台命令或 `wait: true` 的阻塞调用；Esc 取消，留空只放走 |
| 默认值 | `shift+down` | `ctrl+shift+b` |
| 合法值 | pi 的 KeyId：`shift+down`、`alt+shift+b`、`f5`…… | 同左 |
| 生效 | 需要 `/reload` | 需要 `/reload` |

默认值按平台取，三个平台的答案今天相同（linux、win32、darwin 各有一行，改一处的理由要写进 ADR）。取值走 pi 自己的语法：修饰键是 `ctrl`、`shift`、`alt`、`super`，另外接受三个键盘上的叫法——`option`（macOS 的 `alt`）、`cmd` 与 `command` 与 `win`（都是 `super`）。顺序不限，写 `alt+shift+b` 和 `shift+alt+b` 是同一个键；规范化后按 `ctrl`、`shift`、`alt`、`super` 排列，所以 `/hotkeys` 里显示的是 `Shift+Alt+B`。

下面三种值一律拒绝，并且是在**加载时**抛出，pi 会打印成 “Failed to load extension: …”：

```
settings.shortcuts.tasks does not accept the modifier "hyper"; a modifier is one of ctrl, shift, alt, super, optionally spelled option (alt), cmd or command or win (super); received "hyper+b"
settings.shortcuts.release does not accept the key "nope"; a key is a letter or digit, or a name pi knows: escape, tab, …; received "ctrl+nope"
settings.shortcuts.tasks (from project) and settings.shortcuts.release (from agent) are the same key "ctrl+shift+b"; one press cannot open the panel and let a waiting command go, so one of them would never fire
```

两个键撞不撞按**解析后的形态**比，不是按字面：pi 自己的冲突检查只比小写字符串，`alt+shift+b` 与 `shift+alt+b` 在它眼里是两个键，而终端送上来的是同一次按键。

为什么默认值仍是 `ctrl+shift+b`：它是这两个键出现之前的键，改默认等于替所有人换键。代价写在明处——把键绑在程序之前吃掉的终端不多，但确实有（本机 herdr-app 的 `keys.json` 里 `ctrl-shift-b` 在 `global` 段是切侧栏，程序收不到）；不在 Kitty 键盘协议里的终端还会把 `ctrl+shift+b` 与 `ctrl+b` 送成同一个字节。改用 `alt+shift+b` 也有代价：字母带 Shift 只有 CSI u 那条路分得开（pi 会协商，herdr-app 会跟随），macOS 上 herdr-app 的 `option_as_alt` 默认 `auto`，只在 US / US International / ABC / ABC-India 布局把 Option 当 Alt。

换键只要写一处，所有表面一起跟着走：`/hotkeys` 里的注册、状态行与面板底部的提示、`pretty_task_bg_run` 两段参数描述、改道卡片与工具返回里的原因从句。

在 `/pretty-task-tasks` 设置页里改键不需要手打：光标停在 `shortcuts.tasks` 或 `shortcuts.release` 上按 Enter 进入录制，接着按下的那一次键就是新值（`Shift+Alt+B` 直接显示成它规范后的样子），Enter 保存、Esc 放弃。`escape` 与 `alt+q` 本身就是取消键，不能在面板里录，要绑它们得手写进文件。终端没有协商 Kitty 键盘协议时字母带 Shift 会退化成 `alt+b`，这时页面会提示一句「`/reload` 后用 `/hotkeys` 复核」。

## 四层配置、面板编辑与为什么只从一个地方读

`"settings"` 的合法键、取值约束、默认值、需不需要 `/reload`、按平台可见性、环境变量映射、键在设置页的分组顺序与分组标题/页签标签，全部由 `src/config/pretty-task.schema.json` 这一份 JSON Schema 派生（[ADR-0079](adr/0079-configuration-is-one-json-schema-and-the-settings-page-is-generated.md)、[ADR-0080](adr/0080-config-runtime-uses-pi-settings.md)）；下面这张键表由 `npm run sync-settings-table` 从 schema 生成，单元测试会拦住过期表。`src/config/settings.ts` 统一读取并合成一个 `Settings` 值交给需要它的模块（[ADR-0029](adr/0029-settings-in-config-files-and-panel.md)），按四层优先级从高到低决出当前生效值：

- `env`：`process.env` 中 schema 声明了 `x-env` 的 `PI_PRETTY_TASK_*` 环境变量（已冻结为最高优先级覆盖层，未来新增配置项只进 `pretty-task.json`，不再新增环境变量）；
- `project`：项目级 `<项目根>/.pi/pretty-task.json` 的 `"settings"` 对象；
- `agent`：全局 `$PI_CODING_AGENT_DIR/pretty-task.json`（默认 `~/.pi/agent/pretty-task.json`）的 `"settings"` 对象；
- `default`：内置默认值。

两层 `pretty-task.json` 同时承载 `"settings"` 与 `"templates"`，顶层只读 `"$schema"`、`"settings"`、`"templates"` 三个键。`"$schema"` 引用上面那份 schema，扩展每次保存都会把它写成第一个键；旧文件缺了它照常加载，不出警告：

```json
{
  "$schema": "https://raw.githubusercontent.com/mystery4f/pi-pretty-task/main/src/config/pretty-task.schema.json",
  "settings": {
    "outputCapBytes": 20971520,
    "maxRunningTasks": 20,
    "notify": "on",
    "retentionDays": 7,
    "adoptForeground": "off",
    "foregroundTimeoutSeconds": 0,
    "panelHeight": 20,
    "panelPosition": "editor-slot",
    "shortcuts": {
      "tasks": "shift+down",
      "release": "ctrl+shift+b"
    },
    "wakeBus": { "enabled": false },
    "shell": "bash"
  },
  "templates": {
    "test": { "command": "npm test -- --run", "cwd": "packages/app", "timeoutSeconds": 600 }
  }
}
```

<!-- settings-table:start -->
| 键 | 分组 | 环境变量 | 平台 | 取值 | 默认 | 改后 |
| --- | --- | --- | --- | --- | --- | --- |
| `settings.outputCapBytes` | PROCESS | `PI_PRETTY_TASK_OUTPUT_CAP_BYTES` | 全部 | 整数 ≥ 1 | `20971520` | 立即 |
| `settings.maxRunningTasks` | PROCESS | `PI_PRETTY_TASK_MAX_RUNNING_TASKS` | 全部 | 整数 ≥ 1 | `20` | 立即 |
| `settings.adoptForeground` | PROCESS | `PI_PRETTY_TASK_ADOPT_FOREGROUND` | 全部 | `on` / `off` | `"off"` | 需 `/reload` |
| `settings.foregroundTimeoutSeconds` | PROCESS | `PI_PRETTY_TASK_FOREGROUND_TIMEOUT` | 全部 | 整数 0–2147483 | `0` | 立即 |
| `settings.notify` | NOTIFICATIONS & RETENTION | `PI_PRETTY_TASK_NOTIFY` | 全部 | `on` / `off` | `"on"` | 立即 |
| `settings.retentionDays` | NOTIFICATIONS & RETENTION | `PI_PRETTY_TASK_RETENTION_DAYS` | 全部 | 整数 ≥ 1 | `7` | 需 `/reload` |
| `settings.shell` | SHELL | `PI_PRETTY_TASK_SHELL` | Windows | `cmd` / `bash` | `"bash"` | 立即 |
| `settings.shellPath` | SHELL | `PI_PRETTY_TASK_SHELL_PATH` | Windows | 字符串 | — | 立即 |
| `settings.posixShell` | SHELL | `PI_PRETTY_TASK_POSIX_SHELL` | POSIX | `inherit` / `bash` / `sh` | `"bash"` | 立即 |
| `settings.posixShellPath` | SHELL | `PI_PRETTY_TASK_POSIX_SHELL_PATH` | POSIX | 字符串 | — | 立即 |
| `settings.shortcuts.tasks` | SHORTCUTS | — | 全部 | 字符串 | — | 需 `/reload` |
| `settings.shortcuts.release` | SHORTCUTS | — | 全部 | 字符串 | — | 需 `/reload` |
| `settings.wakeBus.enabled` | WAKE BUS | — | 全部 | true、false | `false` | 需 `/reload` |
| `settings.panelHeight` | PANEL | — | 全部 | 整数 10–60 | `20` | 立即 |
| `settings.panelPosition` | PANEL | — | 全部 | `editor-slot` / `overlay` | `"editor-slot"` | 立即 |
<!-- settings-table:end -->

前十个标量项按字段独立取最高已定义层（两个快捷键也是标量：写在哪一层就由哪一层拥有）。当前平台的 `(*Shell, *ShellPath)`（Windows 为 `shell` + `shellPath`，POSIX 为 `posixShell` + `posixShellPath`）作为**单层内成对、跨层整组覆盖**的原子对：
- 任一层只要给出了 `*ShellPath`，同一层必须同时给出对应的 `*Shell`，禁止跨层凑对；
- 按 `env` > `project` > `agent` > `default` 找到第一个定义了 `*Shell` 的层后，整组采用该层的 `(*Shell, *ShellPath)`；该决胜层未写 `*ShellPath` 时即对该 shell 执行自动搜寻，绝不继承更低层的 `*ShellPath`。

`PI_PRETTY_TASK_*` 环境变量与两层 `pretty-task.json` 的 `"settings"` 均采取严格入口校验：

```
PI_PRETTY_TASK_NOTIFY_TIMEOUT is not a key this version reads; known keys: PI_PRETTY_TASK_OUTPUT_CAP_BYTES, PI_PRETTY_TASK_MAX_RUNNING_TASKS, PI_PRETTY_TASK_NOTIFY, PI_PRETTY_TASK_RETENTION_DAYS, PI_PRETTY_TASK_SHELL, PI_PRETTY_TASK_SHELL_PATH, PI_PRETTY_TASK_POSIX_SHELL, PI_PRETTY_TASK_POSIX_SHELL_PATH, PI_PRETTY_TASK_ADOPT_FOREGROUND, PI_PRETTY_TASK_FOREGROUND_TIMEOUT
```

只要环境变量或任一存在的 `pretty-task.json` 出现 JSON 语法错误、非法类型、越界值、非当前平台的 shell 键或未同层配对的 `*ShellPath`，`readSettings()` 直接抛错阻断扩展加载；`"templates"` 内有字段错误时由 `loadTemplates()` 报告 stderr 并按文件降级模板。

**拼错的键不再是致命的**（ADR-0029，修订 2026-12-07）：顶层多写的段（如 `"plugins"`）、`"settings"` 里不认识的键（如 `"notifyy"`）、`"shortcuts"` 下不认识的叶子，都只跳过那一个键并记一条警告，扩展照常加载；警告只出现在 `/pretty-task-tasks` 设置页顶部的 `⚠` 行里，不在启动输出里。值仍然严格：类型不对、越界、`shortcuts` 里的值不是一个合法 KeyId，都在加载时抛错——值会进执行路径，坏值当场报错比跑到一半再炸好。旧的扁平名 `tasksShortcut` / `releaseShortcut` 同样只跳过并警告，警告里写明改成 `shortcuts.tasks` / `shortcuts.release`。


`settings.wakeBus.enabled` 默认 `false`，此时行为与旧版逐字一致（每会话各自 watch、独占源只提示）。设为 `true` 并 `/reload` 后，首个需要总线的会话按需拉起每个 `agentDir` 一个机器级总线进程（Unix socket 或 Windows 命名管道），同一 Wake source instance 只 `watch()` 一次，事件按实例序号扇给订阅会话；每个会话仍有自己的订阅、`<cwd>/.pi/tasks/<sessionId>/sources/bus-cursors.json` 游标和每条 event-loop 记录的 200-key 去重环。`exclusive: true` 源在总线上只允许第一个订阅会话认领，其他会话收到 `exclusive-claimed` 且不进入监听；最后一个客户端断开 30 秒后总线退出。总线模式下 `ctx.state` 改为按机器实例落盘（用户级与项目级分开、带参数哈希），`process.cwd()` 不是会话目录（用 `ctx.dir`），`ctx.notify` 广播给该实例所有订阅会话，事件历史由总线唯一写者按 `reportOutcome` 合并。总线订阅失败（如源在总线侧加载失败）时退回本会话本地 watch，`pretty_task_wake_sources` 与 `/pretty-task-test-source` 的 `watch:` 行写出 `bus` 或 `local` 与原因，会话侧唤醒日志追加到 `<agentDir>/pretty-task/wake.log`（[ADR-0067](adr/0067-wake-bus-fallback-is-visible.md)）。详见 [ADR-0064](adr/0064-machine-wide-wake-source-event-bus.md)。
在 `/pretty-task-tasks` 面板列表页按 `s` 可进入配置视图（`mode = "settings"`，`←` 返回列表）：
- 标题栏显示当前写回的目标文件作用域，默认 `project`，按 `t`（或 `Tab`）切换为 `agent`；
- 每行展示配置项名、当前生效值、来源标记（`env` / `project` / `agent` / `default`）及当前目标文件中的值；若某项正被 `env` 覆盖，界面显式提示文件修改被环境变量遮蔽；
- 按 `Enter` 切换枚举/开关项或编辑数值/路径项，按 `d` 清除当前目标文件中该项的设定（清除 `shell` / `posixShell` 时同层的 `*ShellPath` 一并清除），所有写回均通过 `writeAtomic` 原子更新 `"settings"` 并完整保留同文件内的 `"templates"`；
- `outputCapBytes`、`maxRunningTasks`、`notify`、`foregroundTimeoutSeconds`、当前平台的 shell/路径、`panelHeight` 与 `panelPosition` 在保存后立即生效：前几项作用于后续新启动的任务与通知，`panelHeight` 直接重排当前面板，`panelPosition` 关掉当前面板并在新位置重开（仍停设置页并保留目标文件、页签、搜索文本与选中项）；`adoptForeground`、`retentionDays`、两个快捷键与 `wakeBus.enabled` 固定标注 `requires /reload`：快捷键在加载时注册给 pi，注册无法撤销，所以面板里改了值要重载才生效。

## 面板高度与位置

`panelHeight`（10–60 的整数行，默认 20）与 `panelPosition`（`editor-slot` 默认，或 `overlay`）属于 `PANEL` 分组，没有环境变量（[ADR-0050](adr/0050-panel-height-and-position-are-settings.md)）。列表页与设置页每次渲染按 `min(panelHeight, 终端行数 − 2)` 固定高度，终端更矮时由面板自己裁剪；详情页与 Iteration 页仍按 pane 预算。保存或还原 `panelHeight` 后当前面板立即重排；保存或还原 `panelPosition` 后先落盘，再关闭当前面板并按新位置重开，仍停在设置页并保留目标文件、页签、搜索文本与选中项。`overlay` 只设置宽度 `90%` 与边距，不锁 `maxHeight`，所以调高行数在浮层里也能立刻长高。

## 上限如何落到进程上

上限与 shell 策略都来自同一个 `Settings`：扩展入口 `src/index.ts` 在注册任何工具之前调用 `readSettings()`，把环境读成 `Settings`，再按 `settings.templatePaths` 读模板文件；`settings.outputCapBytes`、`settings.maxRunningTasks` 与 `settings.shellPolicy` 交给 `ProcessTasks`，输出上限与 shell 进入 supervisor 的输出写入点与 `spawn` 调用，任务上限在 `start` 与 `launch` 之前数一次记录。`pretty_task_bg_run` 的 `shell` 在 `spawn` 之前解析完，不支持的取值不会留下一条跑不起来的记录。超限与超时都不引入第二套终止机制：它们只是带着原因调用 `ProcessTasks.stop()`，与 `pretty_task_bg_kill` 走同一条路。读输出时 `src/tasks/base/decode.ts` 是唯一解码点，`src/tasks/base/output.ts` 的尾巴读取与 `pretty_task_bg_logs` 的整段读取共用它。
