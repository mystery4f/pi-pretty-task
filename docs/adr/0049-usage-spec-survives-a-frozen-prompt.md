# 0049 — 系统提示词被冻结时，把使用规范追加到冻结文本

## 状态

已接受（2026-12-13）

## 背景

- 真实会话里 `pretty-task` 的使用规范段到不了模型。`src/index.ts` 的 `before_agent_start` 只往 `event.systemPromptOptions.sections` 写 `<pretty-task>`。
- pi 的 runner 把先前任何 `before_agent_start` handler 返回的 `systemPrompt` 存进 `systemPromptOptions.forceSystemPrompt`（`dist/core/extensions/runner.js`）；`buildSystemPromptState` 只要 `forceSystemPrompt` 是字符串，就把整段冻结文本当作系统提示词，`sections` 完全不渲染（`dist/core/system-prompt.js`）。
- 本机 `~/.pi/agent/settings.json` 的 packages 里，`npm:pi-skill-gate` 与 `npm:@isr4el-silv4/persona` 每轮都 `return { systemPrompt }`，且都排在 `pi-pretty-task` 前面，所以规范段有 transcript、没线路。线路探针（真实 pi 会话加载本包，假模型应答）抓到的段标签只有 tools、rules、docs、model、cwd、ponytail、memory_guidance，`<pretty-task>` 出现 0 次。
- 第一版照 `pi-dual-mem` 提交 `74f133e` 的写法读 `forceSystemPrompt`；线路探针显示段存在，但用户侧检查仍看不到。改为与 `pi-extensions` 的 `src/extensions/codegraph-guidance.ts` 相同：直接读 handler 拿到的 `event.systemPrompt`，没有 `<pretty-task>` 就追加，有就跳过。

## 决策

- `attachUsageSection` 照旧写 `sections`。没有冻结者时这是唯一路径，ADR-0032 的缓存判据仍成立：pi 按节 diff，只补变化的部分。
- 新增纯函数 `appendUsageSectionToPrompt(prompt, options)`。`selectedTools` 含本插件工具时，若 `prompt` 已含**完整的渲染节**（`<pretty-task>\n${USAGE_SPEC}\n</pretty-task>`）就返回 `undefined`；否则返回 `{ systemPrompt }`，把该节追加在 `prompt` 后（空串时只返回这一节）。`prompt` 是 handler 读到的 `event.systemPrompt`：未冻结时 `attachUsageSection` 已让 getter 渲染出段，冻结时没有，完整节因此能判断走哪条路。
- `before_agent_start` handler 在 `attachUsageSection` 之后调用它，并把返回值交给 pi。返回值与段文本都是编译期常量，每轮字节一致，因此不会比冻结本身再多一次缓存失效。
- 不改用户的 `~/.pi/agent/settings.json`，也不要求调整 packages 顺序：冻结者存在时，追加是包自己的兜底。

## 后果

- 冻结场景下系统提示词里 `<pretty-task>` 恰好出现一次；没有冻结者的会话仍走 sections diff，不额外重付。
- 行为由 `test/unit/usage-spec.test.ts`（纯函数的四种分支）与 `test/integration/system-prompt-injection.test.ts`（真实组合根注册的 handler）钉住。
- 如果未来 pi 改变 `event.systemPrompt` 的渲染或冻结语义，改 `appendUsageSectionToPrompt` 的调用点与这两组测试。
- 判据必须是完整的渲染节，不能是裸标签：项目 `AGENTS.md` 在正文里提到 “the `<pretty-task>` section”，裸标签判据会把这句话当成段已存在而永远跳过追加。
