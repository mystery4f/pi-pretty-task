---
type: source
title: 用 hc 起 pi 会话：send 要补 enter，herdr 技能未进 gate
status: insight
category: tooling
created: 2026-12-29
updated: 2026-12-29
slug: hc-pi-sessions-on-windows-enter-and-gate
---

# 用 hc 起 pi 会话：send 要补 enter，herdr 技能未进 gate

用 `hc`（`~/AppData/Local/Programs/herdr-core/hc`）在本机 Windows 起独立 pi 会话：

- 启动：`hc run --bg --name bus-demo-3 --cwd <repo> pi --model opencode-go/deepseek-v4.1-flash`（不加 `--model` 会吃 settings.json 里的 defaultModel）。
- `hc send <终端> "<文字>"` 在 pi 尚未就绪时只粘贴不回车（`hc get` 显示 `turn 0`，`hc read` 里文字留在输入框）→ 必须 `hc keys <终端> enter` 才提交；`~/.pi/agent/skills/herdr/SKILL.md` 建议先 `hc wait <t>` 再 send。
- `hc read <t>` 看屏，`hc kill <t>` 结束（会连同会话里的 loop 一起死掉）。
- 该 `herdr` 技能文件存在（132 行，写全了 hc 的 run/send/keys/wait/read/kill）但不在 `~/.pi/agent/config/skill-gate.json`，gate 决定可见性 → 它不进可选技能列表，模型只能 `hc --help` 摸。把 `"herdr": "enabled"` 加进 gate 并 /reload 即可。

*Category: tooling*

---
*Captured: 2026-12-29*

## Related

_Add links to related pages._
