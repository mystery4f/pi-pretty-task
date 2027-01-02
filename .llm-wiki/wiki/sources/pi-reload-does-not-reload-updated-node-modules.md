---
type: source
title: pi /reload 不重载更新后的依赖模块
status: insight
category: devops
created: 2027-01-02
updated: 2027-01-02
slug: pi-reload-does-not-reload-updated-node-modules
---

# pi /reload 不重载更新后的依赖模块

A long-running pi process keeps already-imported ES modules in its module cache. After a dependency under `node_modules` is replaced locally (for example installing an updated `@mystery4f/pi-settings` tarball), `/reload` still runs the old module: pi-dual-mem's boot bundle threw `(0 , _piSettings.loadConfigFileSync) is not a function` even though the installed dist exported it and a fresh `node --input-type=module -e "import('./dist/...')"` import returned the function. Diagnosis: compare the installed node_modules export and a fresh Node import; jiti cache had no entry. Fix: fully quit and restart pi — `/reload` is not enough for updated dependency modules.

Confirmed with pi-pretty-task loaded file, while pi-dual-mem failed until restart.

*Category: devops*

---
*Captured: 2027-01-02*

## Related

_Add links to related pages._
