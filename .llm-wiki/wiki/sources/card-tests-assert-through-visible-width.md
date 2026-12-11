---
type: source
title: Width-limited card cuts the tail a test asserts
status: insight
category: testing
created: 2026-12-11
updated: 2026-12-11
slug: card-tests-assert-through-visible-width
---

# Width-limited card cuts the tail a test asserts

pi-pretty-task 2026-12-11 实测：卡片行按 100 列封顶渲染，`truncateToWidth` 截断时还会附 `\u001b[0m` reset。两件事让「断言一行的尾巴」变得不可靠：
- fakeTheme 输出的是 `<token>` 字面标签（如 `<dim>`），`visibleWidth` 把它们计入宽度，于是 80 列的测试宽度下状态行尾部会被截掉。
- `plainTheme` 下也可能出现 ESC，`line.length` 与可见宽度不相等。

当天因此改了两处断言：`test/integration/cmd-loops.test.ts` 的 `exit code: 7` 改为 `failed`；`test/integration/completion-notice.test.ts` 删掉 `exit code: 0` 的绘制断言。改的都是「行尾片段」，行内容本身没错，是断言选错了位置。

规则（已写进 `AGENTS.md` Conventions）：卡片类测试先过 `stripTerminalSequences` 或 `visibleWidth` 再断言；断言行首、状态标签这类稳定片段，不要断言被宽度裁掉的尾巴。

教训：渲染测试的断言面要选「不会被布局规则改写的部分」；一旦断言依赖宽度计算结果，它就同时依赖字体、主题 token 长度与卡片宽度上限。

*Category: testing*

---
*Captured: 2026-12-11*

## Related

_Add links to related pages._
