---
type: source
title: "Observation: Wake bus stale metadata from hard-killed daemon broke Windows CI"
tags:
  - wake-bus
  - windows
  - ci
  - metadata
  - stale-pid
  - bugfix
status: observation
created: 2026-12-30
updated: 2026-12-30
slug: obs-2026-12-30-wake-bus-stale-metadata-from-hard-killed-daemon-broke-window
relevance: medium
observed_at: 2026-12-30T06:15:54.713Z
source_context: Fixing wake-bus integration test timeouts
---

# 🔍 Observation: Wake bus stale metadata from hard-killed daemon broke Windows CI

`readBusMetadata` (src/sources/bus/endpoint.ts) returned bus-v1.json even when its pid was dead. On Windows, stopDaemon's `process.kill(pid, "SIGTERM")` is a hard kill (TerminateProcess): the daemon's SIGTERM handler and stop cleanup never run, so the metadata file stayed behind and test/integration/wake-bus.test.ts waited 20s for it to vanish (3 tests red; verify (windows-latest) failed on every run since the bus landed). Fix in a79e010: readBusMetadata returns undefined when `isProcessAlive(record.pid)` is false; unit test covers dead-pid metadata and stale-file unlink via removeBusMetadataIfNonce. All 8 CI jobs green afterward (run 52692795919).

*Relevance: medium*
*Context: Fixing wake-bus integration test timeouts*
*Tags: wake-bus windows ci metadata stale-pid bugfix*

---
*Observed: 2026-12-30T06:15:54.713Z*
