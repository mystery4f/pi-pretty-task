---
type: source
title: 面板预览金样要钉环境，不只是键名
status: insight
category: devops
created: 2026-12-07
updated: 2026-12-07
slug: preview-golden-pins-the-environment-not-just-keys
---

# 面板预览金样要钉环境，不只是键名

`docs/preview-frames.txt` 是面板文字的金样，它存的是**解析后的值**（`shell  bash  [default]`），不是键名。只钉键名清单不够：`readSettings` 的 `platform` 参数同时决定键名和 shell 策略的解析结果，真实平台在 Linux runner 上得到 `auto (default)`，与 Windows 的 `bash` 不同。

```js
// scripts/preview/render.mjs
const snapshot = readSettings({
  env: { PI_PRETTY_TASK_MAX_RUNNING_TASKS: "6", EXEPATH: "C:\\Program Files\\Git\\usr\\bin" },
  platform: "win32",   // 键名 + 值 + shell 策略一起钉
  probe: () => true,
});
```

`platform: "win32"` 让 `windowsPolicy` 去找 bash.exe（`src/tasks/process/shell.ts` 的 `findWindowsBash`），没有 Git Bash 的 runner 会抛 `needs bash.exe; searched …`。补一个 `EXEPATH`（Git Bash 自己会导出的变量，值为绝对路径）就让它从第一个来源拿到候选，`probe: () => true` 接受，`[default]` 标记保持不变。

代价教训：三轮 CI 才收敛 —— 先钉 TZ（时区进时间戳）、再钉键名、最后钉值，其实一次性把「快照在哪台机器上解析」想清楚就够。判据：金样里出现任何**由运行环境算出来的**字符串（时间戳、shell 名、路径），fixture 就得把那个环境一起钉死，而不是事后逐条补。

参见 [[sources/preview-images-drift-judged-by-text-not-pixels]]。

*Category: devops*

---
*Captured: 2026-12-07*

## Related

_Add links to related pages._
