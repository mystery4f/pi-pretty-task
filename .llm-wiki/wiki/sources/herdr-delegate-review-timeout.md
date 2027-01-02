---
type: source
title: Herdr delegate 评审要显式 timeoutMs≥600000
status: insight
category: workflow
created: 2027-01-02
updated: 2027-01-02
slug: herdr-delegate-review-timeout
---

# Herdr delegate 评审要显式 timeoutMs≥600000

Delegating a review through Herdr (`subagent` agent `delegate` + `options:{machine:"local"}`) needs an explicit long `timeoutMs` for a large diff. In the dual-mem config-runtime review, calls with `timeoutMs: 300000` and `timeoutMs: 240000` both ended failed with only a timeout-recovery summary, while a third call with `timeoutMs: 600000` completed and produced findings. The helper transcript under `subagent-artifacts/<runId>/delegate_0_transcript.jsonl` still contained the reviewer's analysis, so it can be mined instead of re-dispatching, but the clean fix is to pass `timeoutMs` ≥ 600000 (or 900000) up front. `herdr-subagent` SKILL.md currently gives no timeoutMs guidance — candidate line to add.

*Category: workflow*

---
*Captured: 2027-01-02*

## Related

_Add links to related pages._
