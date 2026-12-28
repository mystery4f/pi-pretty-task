/**
 * Bounded isolated wake-source trials (ADR-0061): temporary state, fresh
 * module load, event/log caps, early exit, timeout and stop cleanup.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { mkdir, readdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  runWakeSourceTrial,
  WAKE_SOURCE_TRIAL_MAX_EVENTS,
  WAKE_SOURCE_TRIAL_MAX_LOG_LINES,
  WAKE_SOURCE_TRIAL_MAX_NOTIFY_LINES,
  type WakeSourceTimers,
} from "../../src/sources/index.js";
import { formatTrialReport } from "../../src/ui/source-commands.js";
import { makeTempDir } from "../support/processes.js";

const cleanup: Array<() => Promise<void>> = [];
const markers: string[] = [];

afterEach(async () => {
  for (const key of markers.splice(0)) {
    delete (globalThis as Record<string, unknown>)[key];
  }
  while (cleanup.length > 0) await cleanup.pop()?.();
});

class ManualTimers implements WakeSourceTimers {
  private next = 1;
  readonly scheduled: Array<{ id: number; ms: number; callback: () => void }> = [];

  setTimeout(callback: () => void, ms: number): unknown {
    const id = this.next++;
    this.scheduled.push({ id, ms, callback });
    return id;
  }

  clearTimeout(handle: unknown): void {
    const index = this.scheduled.findIndex((entry) => entry.id === handle);
    if (index >= 0) this.scheduled.splice(index, 1);
  }

  fireMs(ms: number): void {
    const index = this.scheduled.findIndex((entry) => entry.ms === ms);
    if (index < 0) {
      throw new Error(`no timer scheduled for ${String(ms)}ms`);
    }
    const [entry] = this.scheduled.splice(index, 1);
    entry?.callback();
  }
}

async function waitFor(check: () => boolean, label: string): Promise<void> {
  for (let attempt = 0; attempt < 500; attempt++) {
    if (check()) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`timed out waiting for ${label}`);
}

async function setupSource(fileName: string, text: string) {
  const root = await makeTempDir();
  cleanup.push(() => root.dispose());
  const agentDir = join(root.path, "agent");
  await mkdir(agentDir, { recursive: true });
  const markerKey = `__piPrettyTaskTrialTest_${String(Math.random()).slice(2)}`;
  (globalThis as Record<string, unknown>)[markerKey] = [];
  markers.push(markerKey);
  const file = join(root.path, fileName);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, text.replaceAll("__MARKER__", markerKey));
  return {
    root,
    agentDir,
    file,
    markerKey,
    events: () => (globalThis as Record<string, unknown>)[markerKey] as string[],
  };
}

describe("runWakeSourceTrial", () => {
  it("times out a polling source, cleans its timers once and keeps state in memory", async () => {
    const scope = await setupSource(
      "poller.ts",
      `export default (ctx) => ({
  id: "poller",
  describe: "poll source",
  watch(emit) {
    ctx.log("initial:" + JSON.stringify(ctx.state.get()));
    ctx.state.set({ cursor: 7 });
    emit({ key: " start " });
    ctx.poll(1000, () => {
      emit({ key: "tick" });
      ctx.log("tick:" + JSON.stringify(ctx.state.get()));
      ctx.notify("poll notify");
    });
  },
  stop() {
    globalThis["__MARKER__"].push("poller:stop");
  },
});
`,
    );
    const timers = new ManualTimers();
    const pending = runWakeSourceTrial({
      layer: "user",
      id: "poller",
      file: scope.file,
      agentDir: scope.agentDir,
      durationMs: 2500,
      timers,
    });
    await waitFor(
      () =>
        timers.scheduled.some((entry) => entry.ms === 2500) &&
        timers.scheduled.some((entry) => entry.ms === 1000),
      "poll and timeout timers",
    );
    timers.fireMs(1000);
    timers.fireMs(2500);
    const result = await pending;
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.id).toBe("poller");
    expect(result.describe).toBe("poll source");
    expect(result.end).toBe("timeout");
    expect(result.events.map((event) => event.key)).toEqual(["start", "tick"]);
    expect(result.logs).toEqual(["initial:undefined", 'tick:{"cursor":7}']);
    expect(result.notifies).toEqual(["poll notify"]);
    expect(result.eventCount).toBe(2);
    expect(scope.events()).toEqual(["poller:stop"]);
    expect(timers.scheduled).toEqual([]);
    const files = await readdir(scope.root.path);
    expect(files.sort()).toEqual(["agent", "poller.ts"]);
  });

  it("caps events/log/notify and starts every trial with fresh state and a fresh module", async () => {
    const scope = await setupSource(
      "burst.ts",
      `let loads = 0;
export default (ctx) => {
  loads += 1;
  return {
    id: "burst",
    watch(emit) {
      ctx.log("watch-loads:" + loads + ":state:" + JSON.stringify(ctx.state.get()));
      ctx.state.set({ cursor: 42 });
      emit({ key: "dup" });
      emit({ key: "dup" });
      emit({ key: " clean\\nkey ", at: 123 });
      for (let i = 0; i < 55; i++) emit({ key: "bulk-" + i });
      for (let i = 0; i < 22; i++) ctx.log("log-" + i);
      for (let i = 0; i < 22; i++) ctx.notify("notify-" + i);
      return Promise.resolve();
    },
    stop() {
      ctx.log("stop-log-must-be-dropped");
      globalThis["__MARKER__"].push("burst:stop");
    },
  };
};
`,
    );
    const first = await runWakeSourceTrial({
      layer: "user",
      id: "burst",
      file: scope.file,
      agentDir: scope.agentDir,
      durationMs: 60_000,
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.end).toBe("returned");
    expect(first.eventCount).toBe(58);
    expect(first.events).toHaveLength(WAKE_SOURCE_TRIAL_MAX_EVENTS);
    expect(first.logCount).toBe(23);
    expect(first.logs).toHaveLength(WAKE_SOURCE_TRIAL_MAX_LOG_LINES);
    expect(first.notifyCount).toBe(22);
    expect(first.notifies).toHaveLength(WAKE_SOURCE_TRIAL_MAX_NOTIFY_LINES);
    expect(first.events.slice(0, 4).map((event) => event.key)).toEqual([
      "dup",
      "dup",
      "cleankey",
      "bulk-0",
    ]);
    expect(first.events[2]?.at).toBe(123);
    expect(first.logs).toEqual([
      "watch-loads:1:state:undefined",
      ...Array.from({ length: 19 }, (_, index) => `log-${String(index)}`),
    ]);
    expect(first.logs).not.toContain("stop-log-must-be-dropped");
    expect(scope.events()).toEqual(["burst:stop"]);

    const report = formatTrialReport(first);
    expect(report).toContain("watch: returned before timeout");
    expect(report).toContain("Events (58):");
    expect(report).toContain("… 8 more event(s) not shown");
    expect(report).toContain("Log (23):");
    expect(report).toContain("… 3 more log line(s) not shown");
    expect(report).toContain("Notify (22):");
    expect(report).toContain("… 2 more notify line(s) not shown");
    expect(report).toContain("Reminder: watch() may make real network/API calls");

    scope.events().length = 0;
    const second = await runWakeSourceTrial({
      layer: "user",
      id: "burst",
      file: scope.file,
      agentDir: scope.agentDir,
      durationMs: 60_000,
    });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.logs[0]).toBe("watch-loads:1:state:undefined");
    expect(scope.events()).toEqual(["burst:stop"]);
    const files = await readdir(scope.root.path);
    expect(files.sort()).toEqual(["agent", "burst.ts"]);
  });

  it("reports watch failures and stop failures while still cleaning up", async () => {
    const syncScope = await setupSource(
      "sync-fail.ts",
      `export default () => ({
  id: "sync-fail",
  watch() {
    throw new Error("watch boom");
  },
  stop() {
    throw new Error("stop boom");
  },
});
`,
    );
    const syncTimers = new ManualTimers();
    const syncResult = await runWakeSourceTrial({
      layer: "user",
      id: "sync-fail",
      file: syncScope.file,
      agentDir: syncScope.agentDir,
      durationMs: 60_000,
      timers: syncTimers,
    });
    expect(syncResult.ok).toBe(true);
    if (!syncResult.ok) return;
    expect(syncResult.end).toBe("watch-failed");
    expect(syncResult.watchError).toBe("watch boom");
    expect(syncResult.stopError).toBe("stop boom");
    expect(syncResult.stopTimedOut).toBe(false);
    expect(syncTimers.scheduled).toEqual([]);
    const syncReport = formatTrialReport(syncResult);
    expect(syncReport).toContain("watch: failed: watch boom");
    expect(syncReport).toContain("stop failed: stop boom");

    const rejectScope = await setupSource(
      "reject.ts",
      `export default () => ({
  id: "reject",
  watch() {
    return Promise.reject(new Error("async boom"));
  },
  stop() {},
});
`,
    );
    const rejectTimers = new ManualTimers();
    const rejectResult = await runWakeSourceTrial({
      layer: "user",
      id: "reject",
      file: rejectScope.file,
      agentDir: rejectScope.agentDir,
      durationMs: 60_000,
      timers: rejectTimers,
    });
    expect(rejectResult.ok).toBe(true);
    if (!rejectResult.ok) return;
    expect(rejectResult.end).toBe("watch-failed");
    expect(rejectResult.watchError).toBe("async boom");
    expect(rejectTimers.scheduled).toEqual([]);
  });

  it("stops waiting for a hung stop after five seconds and drops emits after stop", async () => {
    const scope = await setupSource(
      "hung-stop.ts",
      `let captured;
export default () => ({
  id: "hung-stop",
  watch(emit) {
    captured = emit;
    return Promise.resolve();
  },
  stop() {
    captured({ key: "late-key" });
    return new Promise(() => undefined);
  },
});
`,
    );
    const timers = new ManualTimers();
    const pending = runWakeSourceTrial({
      layer: "user",
      id: "hung-stop",
      file: scope.file,
      agentDir: scope.agentDir,
      durationMs: 60_000,
      timers,
    });
    await waitFor(() => timers.scheduled.some((entry) => entry.ms === 5000), "stop timeout timer");
    timers.fireMs(5000);
    const result = await pending;
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.end).toBe("returned");
    expect(result.stopTimedOut).toBe(true);
    expect(result.stopError).toBeUndefined();
    expect(result.eventCount).toBe(0);
    expect(result.events).toEqual([]);
    expect(timers.scheduled).toEqual([]);
    expect(formatTrialReport(result)).toContain("stop timed out after 5s");
  });

  it("drops emits made after a timeout", async () => {
    const scope = await setupSource(
      "late.ts",
      `let captured;
export default () => ({
  id: "late",
  watch(emit) {
    captured = emit;
  },
  stop() {
    captured({ key: "late-key" });
  },
});
`,
    );
    const timers = new ManualTimers();
    const pending = runWakeSourceTrial({
      layer: "user",
      id: "late",
      file: scope.file,
      agentDir: scope.agentDir,
      durationMs: 100,
      timers,
    });
    await waitFor(() => timers.scheduled.some((entry) => entry.ms === 100), "timeout timer");
    timers.fireMs(100);
    const result = await pending;
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.end).toBe("timeout");
    expect(result.eventCount).toBe(0);
    expect(result.events).toEqual([]);
    expect(timers.scheduled).toEqual([]);
  });
});
