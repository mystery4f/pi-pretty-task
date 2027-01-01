# 0076 — 预览管线：真实 pi 壳、动态裁切与短 GIF 拆分

## 状态

已接受（2027-01-01）

## 背景

- README 的 GIF 原先只有一个 35 秒长图：首屏放完所有支线，字幕小、留白固定，mac 终端圆点和模拟 HUD 让画面不像 pi 本身，也和改版后的无框面板冲突（ADR-0075）。
- 原管线把面板高度固定成 35 行、canvas 高度公式写死在 `page.mjs`；面板只会画实际内容，空白占了大半屏，`label` 被 Map 静默覆盖也没人发现。
- 预览基线读 `git show HEAD:docs/preview-frames.txt`，未提交改动对比的是旧提交而不是工作区，容易自我掩盖；源与 loop 的支线也没有统一放进可读的短图里。
- 用户要求（m03844、m03845、m04521）：拆成首屏主短 GIF + 专题短 GIF，按实际内容裁切，字幕变成步骤编号 + 动作/结果并放在标题栏下方，去掉常驻 legend，补 Spotlight/焦点高亮与轻量过渡，保留真实组件与字节级门禁。

## 决策

### 资产结构

- `docs/preview.gif`：首屏主图，13 帧、19.3 s，只讲普通会话长命令 → `ctrl+shift+b` 改道 → 卡片落下 → `Shift+↓` 面板 → 日志/筛选/搜索保留查询这一条强因果链。
- `docs/preview-loops.gif`：专题短图，9 帧、13.8 s，讲 prompt/command loop 创建、loop 唤醒卡片、迭代记录与命令 loop fire 结局。
- `docs/preview-sources.gif`：专题短图，9 帧、13.7 s，讲事件 loop 与内置 GitHub 源 / 自定义 presence 源的发现、监听与历史；每帧带 `demo fixture` 角标。
- 静态图保留 7 张；删除 `preview-iteration.png`、`preview-cmdloop.png`、`preview-eventloop.png`，由对应专题 GIF 覆盖。

### 真实组件与确定性 pi 壳

- 面板、卡片、摘要挂件、消息卡都从构建后的 `dist/` 导入真实组件，不手画假界面；GIF 外层是 `scripts/preview/pi-shell.mjs` 的确定性 pi 终端壳（标题栏、用户块、assistant/thinking/tool call 回执、编辑器与状态行），主图任务记录读 `record.mjs` 的采证快照，专题开头读 `fixtures.mjs`。
- `manifest.mjs` 仍是唯一事实源：三张 GIF 的帧、时长、字幕、按键 badge、mark、hint、focus/spotlight、fixture 标记与 `STILLS` 全在它那里；主图与专题的时长区间分别收紧为 18–20 s 与 12–15 s。

### 画面与字幕

- `page.mjs` 改 pi 深色主题：去掉 mac 圆点、累计按键 HUD 与固定焦点边框；标题栏下方是 20px 无衬线大字幕（步骤编号 + 动作 → 结果），正文 17px 等宽；当前动作只显示当前帧键帽与 `demo fixture` 角标。
- 画面高度完全由 DOM 实测决定；`render.mjs` 的 `capture()` 拒绝重复 label 并裁掉底部空行、把连续空行压成一行，消除固定留白；`hint` 只在首尾两帧出现。
- 关键帧拉长停留，保留焦点行高亮与轻量聚光（spotlight）；步间切换靠字幕/键帽变化，不引入真实动画帧。GIF 量化从 192 色提到 256 色。

### 管线与门禁

- `preview.mjs` 默认对比工作区 `docs/preview-frames.txt`（或显式 `--baseline <path>`），不再用 `git show HEAD:...`；`--only` 打印局部渲染提示；`docs/preview-layout.json` 记录 DOM 实测宽高、画布与逐帧延时。
- `render.mjs` 的打字步骤必须同时给 `key`（`badge` 只画键帽）；`gif-check.mjs` 按 manifest 检查三张 GIF 的帧数、画布、逐帧延时、体积与时长区间；`test/unit/preview-tour.test.ts` 校验三张 GIF 的帧顺序、字幕、按键白名单、README alt 与 `docs/previews.md` 行。
- 删除不再使用的旧 `session.mjs`；主图任务记录测试改查 `record.mjs` 不引样例与 `pi-shell.mjs` 引用 `record.mjs`。

## Considered Options

- 保留单一长 GIF 只压时长（弃）：首屏仍塞满支线，字幕与留白问题没有解决。
- 录真实屏幕（弃）：结果不可复现，改一行面板不会自动重出，且无法做帧文本与字节门禁。
- 用 ffmpeg/其他编码器（弃）：画布断言与纯 JS 门槛失效，实测体积收益不足以替换。
- 给专题也套采证记录（弃）：本机会话没有 loop/源记录，硬套只会编假 id。

## 后果

- README 首屏只放主线短图，loop 与 source 支线各有独立短图；每张 ≤1 MiB、总时长仍在 36 s 硬上限内。
- 预览截图与 pi 实际界面一致，面板改版（ADR-0075）直接体现在画面里；测试与文档都必须跟三张 GIF 的 manifest 顺序同步。
- 本地视觉基线需要按新 pi 主题重新生成；CI 仍以文本快照、GIF 字节校验与单测为主。

## 实现者必须测试与文档化的清单

### 测试

- `test/unit/preview-tour.test.ts`：三张 GIF 的帧数/顺序/时长/唯一性、`demo fixture` 全为 true、按键白名单、README alt 顺序与 `docs/previews.md` 行顺序。
- `scripts/preview/gif-check.mjs` 与 `npm run preview:check`：三张 GIF 的画布、帧延时、体积与时长区间；`docs/preview-frames.txt` 与现场文本帧一致。
- `test/unit/preview-plan.test.ts` 与 `readme-coverage.test.ts`：多 GIF 计划与 README ↔ 表格 ↔ 磁盘覆盖。
- 视觉回归 `npm run preview:visual`：接受新 pi 主题基线后通过。

### 文档

- `docs/previews.md` 写明三张 GIF 的帧标签、时长、管线文件职责、保留/删除静图与踩坑。
- README 主图与两张专题图的 alt 按 manifest 顺序更新。
- 文档索引页加 ADR-0076 行。
