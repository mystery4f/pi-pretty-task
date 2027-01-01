# README 截图

README 里的图不是手工画的，是脚本驱动**仓库里真实的面板组件**渲染出来的：改 `src/ui/panel/` 之后重跑一次，图跟着变，不会和代码漂开。GIF 外面套的是一层确定性的 pi 终端壳（标题栏、编辑器、状态行），面板与卡片始终来自 `dist/`。

## 重新生成

```bash
npm run preview                              # = npm run build && node scripts/preview/preview.mjs；只重写变化的图
npm run preview -- --all                     # 忽略 diff，全量重写所有静图与 GIF
npm run preview -- --only preview-loops.gif  # 只重写这一张（静图名或 GIF 文件名），其余文件不碰
npm run preview -- --baseline <path>         # 与指定的文本帧快照比较，默认比工作区的 docs/preview-frames.txt
npm run preview:dump --only <label>          # 只打文字帧，不起浏览器
npm run preview:visual                       # 关键静图像素 SSIM 对比（--write 接受当前图为基线）
```

`--only` 会明确在输出里标明这是局部渲染：`docs/preview-frames.txt` 与其余图片不会重写。基线比较只读工作区里的 `docs/preview-frames.txt`（或 `--baseline` 指定的显式文件），不再用 `git show HEAD:...`。

产物直接写进 `docs/`，每张图对应 README 里的一段话：

| 文件 | 内容 | 这张证明什么 |
|---|---|---|
| `docs/preview.png` | 进程列表，九条记录、四种状态，dev server 那一行带 `+4.1 KiB ↑` 的生长标记（样例数据，带 `demo fixture` 角标） | 三类记录同屏，跑着的行会自己长 |
| `docs/preview-tail.png` | 打开一个进程：`npm run dev` 在跑，下面是每秒刷新的输出尾巴（样例数据） | 输出落在文件里，一眼看得到最新几行 |
| `docs/preview-chain.png` | 打开一个 chain：三步的顺序、`›` 标着的当前步、每一步会落成的 id（样例数据） | 排队是可见的，失败之后后面的步骤是 `skipped` |
| `docs/preview-settings.png` | 按 `s` 进入设置页：各项设置的来源徽标、目标文件里的值、`live` 还是 `requires /reload`（样例数据） | 四层优先级是看得见的：改哪一层、改了生不生效，不用翻文档 |
| `docs/preview-detach.png` | 改道卡本身：同一张卡的两个触发器（`ctrl+shift+b` 与计时器），带面板底色（样例数据） | 改道留得下，而且说清是谁结束的等待 |
| `docs/preview-cards.png` | 三张消息卡片：失败任务的尾巴、signalled 命令 loop 的报告、一次唤醒送进来的 prompt（样例数据） | 不进 `/pretty-task-tasks` 也知道发生过什么，卡片和模型读到的是同一份事实 |
| `docs/preview-status.png` | 面板关着时编辑器上方的摘要卡：圆角边框里一行「跑着 / 有信号 / 已结束 / 回来的入口」，左键可展开最近记录（样例数据） | 面板收起之后，摘要还在，点一下还能看明细 |
| `docs/preview.gif` | 首屏主动画：13 帧、一轮 19.3 s，顺序与时长只在 `scripts/preview/manifest.mjs` 的 `GIFS[0].frames` 里：`session:prompt`、`session:thinking`、`session:tool`、`session:detach`、`session:card`、`story:start`、`story:open the log`、`story:follow`、`story:finished`、`story:filter running`、`story:filter failed`、`story:search`、`story:keep the query`；标题栏下方是 20px 的「步骤编号 + 动作 → 结果」大字字幕，正文 17px；画面高度按真实内容动态裁切，关键帧有焦点高亮与轻量聚光；没有常驻三行 legend，只在首尾帧给一行上下文提示，每帧带 `demo fixture` 角标 | 一条强因果链：普通会话里敲长命令 → `ctrl+shift+b` 改道 → 任务卡落下 → `Shift+↓` 打开面板 → 看日志 / `f` 筛到失败 / `/` 搜索并保留查询；任务记录逐字取自采证记录 `scripts/preview/record/session.json` |
| `docs/preview-loops.gif` | 专题短动画：9 帧、一轮 13.8 s，标签顺序：`loops:prompt`、`loops:tool`、`loops:result`、`iteration:loops`、`iteration:older loop 1`、`iteration:older loop 2`、`iteration:open loop`、`iteration:open fire`、`cmd-loop:open the loop`；每帧带 `demo fixture` 角标 | 定时/守卫 loop 的列表与迭代记录：一次创建两条 loop、loop 唤醒落成卡片、打开的 loop 页、一次唤醒调用的 tool call、命令 loop 每次 fire 的结局与 exit code |
| `docs/preview-sources.gif` | 专题短动画：9 帧、一轮 13.7 s，标签顺序：`sources:prompt`、`sources:tool`、`sources:result`、`event-loop:loops`、`event-loop:older loop 1`、`event-loop:older loop 2`、`event-loop:older loop 3`、`sources:builtin`、`sources:custom`；每帧带 `demo fixture` 角标 | 事件 loop 与唤醒源：内置 `github` 源与自定义 `presence` 源的发现状态、监听者、历史；样例数据明确标注，避免假 ID 误导 |

README 引用的每一张都必须在上表里、也必须在磁盘上：`test/unit/readme-coverage.test.ts` 会对两边做集合比较，漏一边就红。`test/unit/preview-tour.test.ts` 再检查三张 GIF 的帧顺序、字幕、按键白名单、时长区间与 alt/表格行顺序。

### 保留 / 删除的静态图

- 保留：`preview.png`、`preview-tail.png`、`preview-chain.png`、`preview-settings.png`、`preview-detach.png`、`preview-cards.png`、`preview-status.png`（全部带样例角标）。
- 删除：`preview-iteration.png`、`preview-cmdloop.png`（改由 `preview-loops.gif` 的连续帧覆盖）；`preview-eventloop.png`（改由 `preview-sources.gif` 覆盖）；此前已删除 `preview-failed.png`、`preview-search.png`（主 GIF 已覆盖筛选与搜索）。

需要本机有 Chrome 或 Edge，脚本按常见路径找（Windows 上是 `C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe`），也可以用 `PREVIEW_BROWSER=/path/to/browser` 指定。没有 `ffmpeg` 也行：GIF 由纯 JS 的 `gifenc` 编码。

## 管线

`scripts/preview/` 里的文件各管一段，所有帧表、图片清单、标题、时长与提示都只在 `scripts/preview/manifest.mjs` 一处声明：

- `manifest.mjs` — 单一事实源：`GIFS`（`preview.gif`、`preview-loops.gif`、`preview-sources.gif`，每条含 `out`、`fixture`、`minLoopMs`/`targetLoopMs`、`frames`（`label`/`ms`/`key`/`action`/`result`/`mark`/`hint`/`focus`/`spotlight`））、`STILLS`（输出文件、标题、`fixture`、`visual`）、`LIMITS`（36 s 硬上限 / 1 MiB）与 `SURFACES`。`TOUR` 是主 GIF `frames` 的别名。
- `frames.mjs` — 一次渲染产出全部文字帧：`previewParts()` 返回 `{ stills, gifs }`（每张 GIF 的帧由 `captureTour(gif.frames)` 驱动），`dump.mjs`、`check-frames.mjs`、`preview.mjs` 共用同一份文本；`formatFrames()` 按帧输出带行数的文本。
- `render.mjs` — 用脚本按键驱动 `TasksPanel`，每按一次键 `await panel.settle()` 后 `render(106)` 抓一帧。`capture()` 显式拒绝重复 `label`（抛错而不是静默 Map 覆盖），并裁掉面板底部连续空行（连续空行压成一行、底部空行去掉）；`captureTour()` 按 manifest 的顺序取帧，并断言按键 badge 与 manifest 的 `key` 一致。主图普通会话段由 `pi-shell.mjs` 渲染，面板从 `dist/` 导入，所以必须先 build。预览终端按 26 行高驱动面板。
- `pi-shell.mjs` — 确定性 pi 终端壳：`renderPiMain()`、`renderPiLoops()`、`renderPiSources()` 拼出会话开头（用户 prompt、thinking、tool call、回执、卡片、摘要挂件）与专题开头；面板与卡片调用 `dist/` 真实组件；主图的任务记录读 `record.mjs`，专题开头读 `fixtures.mjs`。
- `page.mjs` — ANSI 转 HTML span，套 pi 深色终端外壳（品牌标题栏、无 mac 圆点、无累计按键 HUD、无焦点边框）；标题栏下方是 20px 的大字字幕（步骤编号 + 动作 → 结果），正文 17px；画面高度按实际 DOM 测量动态裁切；支持 `fixture` 角标、当前帧键帽、`hint` 单行上下文提示、`focus` 行高亮与 `spotlight` 聚光；不再导出 `CANVAS_CHROME`/`LINE_HEIGHT`/`STRIP_LINES` 等高度公式。
- `shoot.mjs` — `playwright-core` 起本机浏览器截图，返回 `{ width, height, buffer, data }` 的 DOM 实测结果；`pngjs` 解码 + `gifenc` 编码。GIF 帧先截 `.window`，再按各帧最大宽高 + 32px 内边距合成统一画布；静态图按 2 倍 `deviceScaleFactor` 渲染；GIF 256 色量化；停留时长只来自 manifest 的 `ms`；GIF 画布取该张最大帧，各帧顶端对齐。
- `preview-plan.mjs` — 纯函数：输入 `shots`、`gifs`、文本 diff、`--only`/`--all` 与缺失文件，输出 `{ shots, gifs }`；按帧 diff 只重建受影响的 GIF，`removed` 中的孤立帧重建全部 GIF。不起浏览器也能单测。
- `preview.mjs` — 按 plan 渲染；基线是工作区的 `docs/preview-frames.txt` 或 `--baseline` 指定文件；`--only` 打印局部渲染提示；把每张静图和每个 GIF 的实测宽高、画布、逐帧尺寸和延时写进 `docs/preview-layout.json`（`stills` + `gifs`）。
- `dump.mjs` — 不起浏览器，把静图与三张 GIF 的每一帧按纯文本打出来（`--only <label>` 只看那一帧）。GIF 的每帧 PNG 默认删掉，`PREVIEW_FRAMES=1 npm run preview` 保留到 `.tmp/preview/`。
- `check-frames.mjs` — 比对 `docs/preview-frames.txt` 与当前文本帧，一次报出全部 changed/added/removed；`--write` 重写快照。
- `gif-check.mjs` — 不用浏览器，遍历 `GIFS` 从每张 GIF 的字节里读帧数、画布、逐帧延时与每帧数据量：要求帧数等于 manifest、布局里的帧标签顺序一致、画布宽高等于 `layout.gifs[out]` 实测的最大帧 + padding、逐帧延时等于 `ms`，并守住每张的时长区间（主图 18–20 s；专题 12–15 s）、36 s 硬上限与 1 MiB 体积上限。`node scripts/preview/gif-check.mjs [gif 路径]` 可单独量一个候选文件。
- `visual-check.mjs` — 视觉回归：对 manifest 里 `visual: true` 的关键静图（`preview.png`、`preview-settings.png`）与基线做全局亮度 SSIM 对比（默认阈值 0.99）；`--write` 接受当前图为基线。CI 的 `verify` 作业也会跑 `npm run preview:visual`，用来抓字幕字号、聚光对比或裁切回归。
- `fixtures.mjs` — 固定的样例场景（面板静图与专题 GIF 共用）；时间基准是常量 `CLOCK`（2026-11-21 09:12 UTC）。
- `card.mjs` / `transcript.mjs` — 卡片、消息卡、摘要卡，全部调用 `dist/` 里的真实渲染函数，不复制一份文案；任何一行超宽就抛错。
- `capture-record.mjs` — 采证脚本：把本机真实会话的 `.pi/tasks/<sessionId>/tasks.json` 原样抄进 `record/session.json`，连同输出尾巴（每文件最多 200 行 / 32 KB）。
- `record.mjs` — 主 GIF 的任务记录源：读采证快照，给出 `STORY_ID`、`storyView()`、`logLines(id)` 与 `PanelSource`；只有名字和命令是 ASCII 的记录进画面。主 GIF 的任务数据只读它，不读 `fixtures.mjs`；专题开头、专题 GIF 与静图读 `fixtures.mjs`，因此每帧/每张带 `demo fixture` 角标。
- `theme.mjs` — 24-bit ANSI 配色（pi 深色主题）与宽度断言（面板每行不超过 106 列、卡片每行不超过 96 列）。
- `preview-plan.d.mts` / `frame-diff.d.mts` / `manifest.d.mts` — 给 TypeScript 的类型声明，不是脚本。

### 门禁分层

- 文本层：`npm run preview:check` 先 build，再跑 `check-frames.mjs`（`docs/preview-frames.txt` 与现场文本帧逐帧一致）和 `gif-check.mjs`（字节、画布、延时、时长、体积）。
- 单元层：`test/unit/preview-tour.test.ts` 验 manifest 唯一性、字幕/提示/按键白名单、README alt、`docs/previews.md` 行、三张 GIF 的帧顺序与时长；`test/unit/preview-plan.test.ts` 验多 GIF 的计划选择；`test/unit/readme-coverage.test.ts` 验 README ↔ 表格 ↔ 磁盘覆盖。
- 视觉层：`npm run preview:visual` 对关键静图做 SSIM 对比（基线在 `docs/preview-baseline/`）；CI 的 `verify` 作业也会运行。
- 编码器没换，因为量过之后不划算：同一版长图，`gifenc`（192 色）出 794.8 KB；`gifsicle -O3` 是 687.8 KB、`--lossy=80` 是 539.6 KB，但都会把逻辑画布按帧并集重写，违反画布实测断言；`gifenc` 降到 128 色是 719.9 KB，代价是深色渐变起带。体积是帧数与像素数的函数，不是编码器的锅。
- 像素量化：现用 `gifenc` 256 色 + pi 深色底，字幕用高亮前景色，让画面字幕在 256 色量化后仍清楚。

## 加一帧或换场景

改哪一页就改 `render.mjs` 里对应函数的按键序列，键名和面板一致（`2`/`3` 切 tab、`f` 循环 filter、`/` 搜索、`\r` 打开、`\u001b[D` 返回、`\u001bq` 退出搜索）。主 GIF 改 `GIFS[0].frames`；专题小动画改对应 `GIFS[i].frames`。

改道那一帧不是面板按键：`ctrl+shift+b` 属于 pi，面板看到的只是"前台命令没了、列表里多了一条"。所以 `renderStory()` 在 `drive()` 前用 `story.holdInFront()` / `story.detachFront()` 改任务状态再抓帧，键名只是帧标签。

新增静图或 GIF 之后，除了 `manifest.mjs` 的 `STILLS`/`GIFS`，还要补 `package.json` 的 `files`、README 的 alt 与本表：README 的检查只认表格里存在的图，表格漏了一行，图就是没有人认领的文件。

## 新功能上线之后

给面板、卡片或状态行加了一页用户看得见的东西之后，二选一，别让它只活在截图之外：

- 补一帧进对应 GIF（`GIFS` 里的那一项）或补一张静图，并写清它证明 README 哪一句（`mark`）；README 的 alt 与上表那一行都要跟着改——`test/unit/preview-tour.test.ts` 按顺序比对三处，`node scripts/preview/gif-check.mjs` 比对字节与布局。
- 不补，并在这一节写下**不补的理由**：这一页只是既有页的细节（命令 loop 的 fires 在主专题里已有结论，进 `preview-loops.gif` 更合适），或者它属于会话记录而不是面板（改道卡在 `preview-detach.png`）。

一帧讲不清一件事就别放，也不要为了"功能都露脸"凑帧。单张 GIF 的体积上限 1 MiB，主 GIF 目标 18–20 s、专题短图 12–15 s；总硬上限 36 s（`LIMITS.maxLoopMs`）仍保留给字节门槛，超了先砍过渡帧，砍了哪帧在提交信息里写明。

### 主 GIF 不补的页面与不补的理由

首屏主 GIF 只讲任务从阻塞到改道、再到读日志/筛选/搜索这一条因果链。其余页面按第二条留在专题图或静图：

- `panel:loops`、`panel:loop-detail`、`panel:iteration`：拆到 `preview-loops.gif`（样例数据，明确带 `demo fixture` 角标），不再塞进首屏。
- `panel:event-loop`、`panel:source-detail`：拆到 `preview-sources.gif`（样例数据），内置 GitHub 源与自定义源各有帧，避免把来源支线压进主叙事。
- `panel:chain-detail`：在 `preview-chain.png` 静图里仍完整可见，主 GIF 不再重复。
- `notice:finished`：结束通知已由列表里的结束行与 `preview-cards.png` 覆盖，主 GIF 用画面内字幕说明即可。
- `status:line`：状态行与摘要卡在 `preview-status.png` 里展示，主 GIF 不再重复。
- `result:blocked`：单次阻塞的结果文本已由 `session:prompt` / `session:thinking` / `session:detach` 体现，不再单独凑帧。

### 为什么没有 chain 和真实 loop 记录的帧

主 GIF 的任务流程段落讲的是一个人的一次操作，任务记录必须来自本机真实记录：命令、输出、id、回执、卡片都逐字取自 `record/session.json`；会话开头的用户 prompt、thinking、tool call 由 `pi-shell.mjs` 按脚本带动画展示。本机三个会话的 store 里全是 process 记录，没有一条 loop 或 chain，所以主 GIF 不引这类记录，也不编假 id。

专题 GIF 明确是样例：`preview-loops.gif` 与 `preview-sources.gif` 用同一份 `fixtures.mjs`，只展示 loop/迭代与源发现状态/历史（内置 `github` 源、自定义 `presence` 源），每帧带 `demo fixture` 角标，不是任务记录。将来录一场真的带 loop 的会话（`node scripts/preview/capture-record.mjs --session <那次会话>`），可以把真实帧补进专题 GIF，并同步更新 manifest、README、本表与 `docs/preview-frames.txt`。

## 踩过的坑

- 面板会记住上次打开的 tab（`rememberedTab` 是模块级变量），所以每个渲染函数开头都调 `rememberPanelTab("processes")`，否则图片内容取决于上一次跑过谁。
- 搜索状态下 `Enter` 不打开详情，`handleSearchInput` 只处理输入和退格；要先 `alt+q` 退出搜索（查询保留）。
- 搜索会连 prompt 正文一起匹配，输入 `web` 会命中 `hourly-review` 的 prompt（"…review the commits… broken." 里的 w-e-b）。要点名某一行，用 `↓` 而不是搜索。
- 打字步骤必须同时给 `key`：输入 `/` 时 `badge` 只是画在键帽上的标记，真正的按键来自 `key: "/"`；只有 badge 没有 key，搜索框不会收到字符。
- 按键序列从面板自己的列表推：`render.mjs` 的 `filterSteps(choice)` 按 `PANEL_FILTERS` 与 `DEFAULT_PANEL_FILTER` 算要按几次 `f`，并让每帧以落到的 filter 命名（`--only failed` 就是靠这个前缀选帧）。默认改成 `all` 之后 `renderSearch()` 一次都不用按，`renderFailed()` 仍是两次（先 `running` 再 `failed`）——数字来自推导，不写死。
- Windows 上 `docs/preview*.gif` 被别的程序打开着（看图软件、浏览器标签）时写不进去，脚本会报 `EBUSY` 并把新图留在 `.tmp/preview/<文件名>`：关掉那个程序再跑一次。
- 画面高度不再写死：`gif-check.mjs` 只信任 `docs/preview-layout.json` 里由浏览器实测的帧宽高、padding 与延时；改 CSS 或字号后必须重跑 `npm run preview -- --all`，否则布局检查会报 canvas 与实测不一致。
- 保留单一事实源：帧数、时长、画面类别、字幕和提示都在 `manifest.mjs`，`gif-check.mjs`、`preview-tour.test.ts`、`preview.mjs` 只读它；新增第二份列表会让三处检查互相漂移。
