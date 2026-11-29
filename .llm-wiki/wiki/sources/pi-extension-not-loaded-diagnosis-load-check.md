---
type: source
title: Diagnosing a pi extension that is installed but not loaded
status: insight
created: 2026-11-29
updated: 2026-11-29
slug: pi-extension-not-loaded-diagnosis-load-check
---

# Diagnosing a pi extension that is installed but not loaded

Sequence that worked on 2026-11-29 when `pretty_task_*` tools were missing from a session although `settings.json` listed the package.

- `registry_plugins` / `registry_tools` are a static registry: they list a package's tools even when the extension failed to load. Compare against the live tool set (codemode `ALL_TOOLS`, or `tool_search`) before concluding the extension is active.
- `src/tasks/base/settings.ts` `parseSettingsObject` throws on unknown `settings.*` keys (ADR-0029), and a project-local git-ignored `.pi/pretty-task.json` with `{"settings": {"statusLine": "full"}}` made `loadExtensions` reject the whole extension ("settings.statusLine is not a key this version reads"). Extension load errors are not persisted in the session record (`scripts/session-grep.mjs "Failed to load extension"` only finds the user's pasted report).
- `node scripts/load-check.mjs` (pi-pretty-task) loads `./src/index.ts` through pi's own `dist/core/extensions/loader.js` and prints `errors[]` or the tool count; it ends with an explicit `process.exit(0)` because the loaded extension keeps timers open (first run hung until `timeout 40`, exit 124).
- A `/reload` or restart that races a config fix still loads the old state: delete the file first, then reload once more.

Related: [[pi-pretty-task 交接v02-收尾状态]]



---
*Captured: 2026-11-29*

## Related

_Add links to related pages._
