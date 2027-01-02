---
type: source
title: settings.test.ts 受本地 .pi/pretty-task.json 影响
status: insight
category: testing
created: 2027-01-02
updated: 2027-01-02
slug: pi-pretty-task-settings-test-reads-local-config
---

# settings.test.ts 受本地 .pi/pretty-task.json 影响

In `/home/shui4/.pi/agent/git/github.com/mystery4f/pi-pretty-task`, `test/unit/settings.test.ts:284` expects `readSettingsIn({ env: {}, platform: "linux", probe: () => true }).maxRunningTasks` to be `20`, but in the main checkout it receives `40` because the untracked local `.pi/pretty-task.json` sets `maxRunningTasks: 40`. The failure disappears in a clean worktree; piped run confirmed `AssertionError: expected 40 to be 20`. This is a hidden ambient-config dependency in the test (or its helper), not a product bug. Candidate fix: isolate `readSettingsIn` from the working directory's `.pi/pretty-task.json` (temp cwd or injected file reader).

*Category: testing*

---
*Captured: 2027-01-02*

## Related

_Add links to related pages._
