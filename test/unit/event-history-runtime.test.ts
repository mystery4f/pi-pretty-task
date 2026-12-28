/**
 * ADR-0063 runtime history: one entry per source event with per-loop outcomes
 * woke/merged/deduped/pending/dropped/invalid, never payload text, and no effect
 * on wake semantics when the history write fails.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  LoadedWakeSource,
  type WakeSource,
  type WakeSourcesSnapshot,
  wakeHistoryDirectory,
  wakeHistoryPath,
} from "../../src/sources/index.js";
import type { EventLoopTask } from "../../src/tasks/base/task.js";
import { EventRuntime } from "../../src/tasks/loop/event-runtime.js";
import { type LoopTaskView, MIN_FIRE_GAP_MS } from "../../src/tasks/loop/loop-tasks.js";
import type { WakeDesk } from "../../src/tasks/loop/wake-desk.js";
import { makeTempDir, waitFor } from "../support/processes.js";

const cleanup: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanup.length > 0) await cleanup.pop()?.();
});

interface FakeTask {
  readonly id: string;
  readonly kind: "event-loop";
  name: string;
  status: string;
  listening: boolean;
  fires: number;
  trigger: { source: string };
  prompt: string;
  iterations: never[];
  dedupeWindow?: string[];
  pendingWakeKeys?: string[];
  pendingWakeCount?: number;
  lastEventAt?: number;
}

class FakeLoopStore {
  readonly tasks = new Map<string, FakeTask>();
  readonly calls: Array<{ id: string; keys: readonly string[] }> = [];

  add(id: string): void {
    this.tasks.set(id, {
      id,
      kind: "event-loop",
      name: id,
      status: "running",
      listening: false,
      fires: 0,
      trigger: { source: "presence" },
      prompt: "react",
      iterations: [],
    });
  }

  view(id: string): LoopTaskView | undefined {
    const task = this.tasks.get(id);
    if (task === undefined) return undefined;
    return { task: task as unknown as EventLoopTask };
  }

  async get(_scope: unknown, id: string): Promise<LoopTaskView | undefined> {
    return this.view(id);
  }

  async list(): Promise<LoopTaskView[]> {
    return [...this.tasks.keys()].flatMap((id) => {
      const view = this.view(id);
      return view === undefined ? [] : [view];
    });
  }

  async setListening(
    _scope: { id: string },
    listening: boolean,
  ): Promise<LoopTaskView | undefined> {
    const task = this.tasks.get(_scope.id);
    if (task === undefined) return undefined;
    task.listening = listening;
    return this.view(_scope.id);
  }

  async wakeEvent(input: {
    id: string;
    source: string;
    keys: readonly string[];
    window: readonly string[];
    lastEventAt: number;
  }): Promise<LoopTaskView | undefined> {
    const task = this.tasks.get(input.id);
    if (task === undefined) return undefined;
    this.calls.push({ id: input.id, keys: [...input.keys] });
    task.dedupeWindow = [...input.window];
    task.lastEventAt = input.lastEventAt;
    task.pendingWakeKeys = [];
    task.pendingWakeCount = 0;
    task.fires += 1;
    return this.view(input.id);
  }

  async recordEventSuspend(input: {
    id: string;
    window: readonly string[];
    lastEventAt: number;
    pendingKeys: readonly string[];
    pendingCount: number;
  }): Promise<LoopTaskView | undefined> {
    const task = this.tasks.get(input.id);
    if (task === undefined) return undefined;
    task.dedupeWindow = [...input.window];
    task.lastEventAt = input.lastEventAt;
    task.pendingWakeKeys = [...input.pendingKeys];
    task.pendingWakeCount = input.pendingCount;
    return this.view(input.id);
  }
}

interface RuntimeRig {
  readonly runtime: EventRuntime;
  readonly emit: (event: { key: string; payload?: unknown }) => void;
}

function makeRig(options: {
  readonly loops: FakeLoopStore;
  readonly agentDir: string;
  readonly projectDir: string;
  readonly now: () => number;
  readonly wakes: { busy: boolean; flush: () => Promise<void>; isBusy: () => boolean };
}): RuntimeRig {
  let emitFn: ((event: { key: string; payload?: unknown }) => void) | undefined;
  const source: WakeSource = {
    id: "presence",
    watch(emit) {
      emitFn = emit as (event: { key: string; payload?: unknown }) => void;
    },
    stop() {},
  };
  const handle = new LoadedWakeSource({
    source,
    layer: "user",
    context: {} as never,
    now: options.now,
    log: () => undefined,
  });
  const snapshot = {
    entries: [],
    loaded: [handle],
    pending: [],
    skipped: [],
  } as unknown as WakeSourcesSnapshot;
  const runtime = new EventRuntime({
    loops: options.loops as never,
    wakes: options.wakes as unknown as WakeDesk,
    agentDir: options.agentDir,
    projectDir: options.projectDir,
    now: options.now,
    loadSources: async () => snapshot,
  });
  cleanup.push(() => runtime.shutdown());
  return {
    runtime,
    emit: (event) => {
      if (emitFn === undefined) throw new Error("source watch has not started");
      emitFn(event);
    },
  };
}

async function settle(): Promise<void> {
  for (let i = 0; i < 6; i++) await new Promise((resolve) => setImmediate(resolve));
}

describe("EventRuntime wake history", () => {
  it("records per-loop outcomes, excludes payloads, survives restart and keeps wakes working", async () => {
    const temp = await makeTempDir();
    cleanup.push(temp.dispose);
    const agentDir = `${temp.path}/agent`;
    const projectDir = `${temp.path}/project`;
    await mkdir(agentDir, { recursive: true });
    await mkdir(projectDir, { recursive: true });
    const loops = new FakeLoopStore();
    loops.add("l1");
    loops.add("l2");
    let clock = 1_000_000;
    const wakes = {
      busy: false,
      isBusy() {
        return this.busy;
      },
      async flush() {
        return undefined;
      },
    };
    const rig = makeRig({ loops, agentDir, projectDir, now: () => clock, wakes });
    const scope = { cwd: projectDir, sessionId: "s1" };
    await rig.runtime.attach(scope);
    await rig.runtime.listen({ ...scope, id: "l1" });
    await rig.runtime.listen({ ...scope, id: "l2" });

    rig.emit({ key: "k1", payload: { secret: "TOP-SECRET-PAYLOAD" } });
    await waitFor(
      "woke recorded",
      async () => (await rig.runtime.wakeHistory(scope, "presence")).length >= 1,
    );
    await settle();
    let entries = await rig.runtime.wakeHistory(scope, "presence");
    expect(entries.at(-1)?.outcomes).toEqual([
      { loopId: "l1", outcome: "woke" },
      { loopId: "l2", outcome: "woke" },
    ]);

    clock += MIN_FIRE_GAP_MS;
    rig.emit({ key: "m1" });
    rig.emit({ key: "m2" });
    await waitFor(
      "merged recorded",
      async () => (await rig.runtime.wakeHistory(scope, "presence")).length >= 3,
    );
    await settle();
    entries = await rig.runtime.wakeHistory(scope, "presence");
    expect(entries.findLast((item) => item.key === "m1")?.outcomes).toEqual([
      { loopId: "l1", outcome: "merged" },
      { loopId: "l2", outcome: "merged" },
    ]);
    expect(entries.findLast((item) => item.key === "m2")?.outcomes).toEqual([
      { loopId: "l1", outcome: "merged" },
      { loopId: "l2", outcome: "merged" },
    ]);

    clock += MIN_FIRE_GAP_MS;
    rig.emit({ key: "k1" });
    await waitFor(
      "dedupe recorded",
      async () => (await rig.runtime.wakeHistory(scope, "presence")).length >= 4,
    );
    entries = await rig.runtime.wakeHistory(scope, "presence");
    expect(entries.at(-1)?.outcomes).toEqual([
      { loopId: "l1", outcome: "deduped" },
      { loopId: "l2", outcome: "deduped" },
    ]);

    wakes.busy = true;
    clock += MIN_FIRE_GAP_MS;
    rig.emit({ key: "p1" });
    await waitFor(
      "pending recorded",
      async () => (await rig.runtime.wakeHistory(scope, "presence")).length >= 5,
    );
    entries = await rig.runtime.wakeHistory(scope, "presence");
    expect(entries.at(-1)?.outcomes).toEqual([
      { loopId: "l1", outcome: "pending" },
      { loopId: "l2", outcome: "pending" },
    ]);
    const pendingL1 = loops.tasks.get("l1");
    const pendingL2 = loops.tasks.get("l2");
    expect(pendingL1?.pendingWakeKeys).toEqual(["p1"]);
    expect(pendingL1?.pendingWakeCount).toBe(1);
    expect(pendingL2?.pendingWakeKeys).toEqual(["p1"]);
    expect(pendingL2?.pendingWakeCount).toBe(1);
    wakes.busy = false;
    clock += MIN_FIRE_GAP_MS;
    await rig.runtime.settled();
    entries = await rig.runtime.wakeHistory(scope, "presence");
    expect(entries.at(-1)?.outcomes).toEqual([
      { loopId: "l1", outcome: "woke" },
      { loopId: "l2", outcome: "woke" },
    ]);

    const l1 = loops.tasks.get("l1");
    if (l1 === undefined) throw new Error("missing l1");
    l1.status = "paused";
    clock += MIN_FIRE_GAP_MS;
    rig.emit({ key: "drop1" });
    await waitFor(
      "dropped recorded",
      async () => (await rig.runtime.wakeHistory(scope, "presence")).length >= 6,
    );
    entries = await rig.runtime.wakeHistory(scope, "presence");
    expect(entries.at(-1)?.outcomes).toEqual([
      { loopId: "l1", outcome: "dropped" },
      { loopId: "l2", outcome: "woke" },
    ]);

    rig.emit({ key: "   " });
    await waitFor(
      "invalid recorded",
      async () => (await rig.runtime.wakeHistory(scope, "presence")).length >= 7,
    );
    entries = await rig.runtime.wakeHistory(scope, "presence");
    expect(entries.at(-1)?.outcomes).toEqual([{ loopId: "", outcome: "invalid" }]);

    const raw = await readFile(wakeHistoryPath(agentDir, "presence"), "utf8");
    expect(raw).not.toContain("TOP-SECRET-PAYLOAD");
    expect(raw).not.toContain("payload");

    await rig.runtime.shutdown();
    const restarted = makeRig({ loops, agentDir, projectDir, now: () => clock, wakes });
    await restarted.runtime.attach(scope);
    await restarted.runtime.listen({ ...scope, id: "l1" });
    expect(await restarted.runtime.wakeHistory(scope, "presence")).toHaveLength(7);
    clock += MIN_FIRE_GAP_MS;
    restarted.emit({ key: "after" });
    await waitFor(
      "post-restart recorded",
      async () => (await restarted.runtime.wakeHistory(scope, "presence")).length >= 8,
    );
    expect((await restarted.runtime.wakeHistory(scope, "presence")).at(-1)?.key).toBe("after");
  });

  it("swallows a history write failure without stopping the wake", async () => {
    const temp = await makeTempDir();
    cleanup.push(temp.dispose);
    const agentDir = `${temp.path}/agent`;
    const projectDir = `${temp.path}/project`;
    await mkdir(agentDir, { recursive: true });
    await mkdir(projectDir, { recursive: true });
    await mkdir(dirname(wakeHistoryDirectory(agentDir)), { recursive: true });
    await writeFile(wakeHistoryDirectory(agentDir), "a file blocks the history directory");
    const loops = new FakeLoopStore();
    loops.add("l1");
    let clock = 1_000_000;
    const wakes = { busy: false, isBusy: () => false, flush: async () => undefined };
    const rig = makeRig({ loops, agentDir, projectDir, now: () => clock, wakes });
    const scope = { cwd: projectDir, sessionId: "s1" };
    await rig.runtime.attach(scope);
    await rig.runtime.listen({ ...scope, id: "l1" });

    rig.emit({ key: "still-wakes" });
    await waitFor("wake happens despite history write failure", () => loops.calls.length === 1);
    expect(loops.calls[0]).toMatchObject({ id: "l1", keys: ["still-wakes"] });
    expect(await rig.runtime.wakeHistory(scope, "presence")).toEqual([]);
    clock += 1;
  });

  it("keeps the 200-key dedupe ring and batched wake outcomes unchanged", async () => {
    const temp = await makeTempDir();
    cleanup.push(temp.dispose);
    const agentDir = `${temp.path}/agent`;
    const projectDir = `${temp.path}/project`;
    await mkdir(agentDir, { recursive: true });
    await mkdir(projectDir, { recursive: true });
    const loops = new FakeLoopStore();
    loops.add("l1");
    let clock = 1_000_000;
    const wakes = { busy: false, isBusy: () => false, flush: async () => undefined };
    const rig = makeRig({ loops, agentDir, projectDir, now: () => clock, wakes });
    const scope = { cwd: projectDir, sessionId: "s1" };
    await rig.runtime.attach(scope);
    await rig.runtime.listen({ ...scope, id: "l1" });

    for (let index = 0; index < 205; index += 1) rig.emit({ key: `k${String(index)}` });
    await waitFor(
      "205 events recorded",
      async () => (await rig.runtime.wakeHistory(scope, "presence")).length >= 205,
    );
    expect(loops.calls).toHaveLength(1);
    expect(loops.calls[0]?.keys).toHaveLength(205);
    const window = loops.tasks.get("l1")?.dedupeWindow ?? [];
    expect(window).toHaveLength(200);
    expect(window).not.toContain("k0");
    expect(window.at(-1)).toBe("k204");
    expect((await rig.runtime.wakeHistory(scope, "presence"))[4]?.outcomes).toEqual([
      { loopId: "l1", outcome: "merged" },
    ]);

    clock += MIN_FIRE_GAP_MS;
    rig.emit({ key: "k0" });
    await waitFor(
      "evicted key wakes again",
      async () => (await rig.runtime.wakeHistory(scope, "presence")).length >= 206,
    );
    expect(loops.calls).toHaveLength(2);
    expect(loops.calls[1]?.keys).toEqual(["k0"]);

    clock += MIN_FIRE_GAP_MS;
    rig.emit({ key: "k204" });
    await waitFor(
      "recent key is deduped",
      async () => (await rig.runtime.wakeHistory(scope, "presence")).length >= 207,
    );
    expect(loops.calls).toHaveLength(2);
    expect((await rig.runtime.wakeHistory(scope, "presence")).at(-1)?.outcomes).toEqual([
      { loopId: "l1", outcome: "deduped" },
    ]);
  });

  it("reads a damaged history file as empty, records late emits as dropped and keeps waking", async () => {
    const temp = await makeTempDir();
    cleanup.push(temp.dispose);
    const agentDir = `${temp.path}/agent`;
    const projectDir = `${temp.path}/project`;
    await mkdir(agentDir, { recursive: true });
    await mkdir(projectDir, { recursive: true });
    const loops = new FakeLoopStore();
    loops.add("l1");
    let clock = 1_000_000;
    const wakes = { busy: false, isBusy: () => false, flush: async () => undefined };
    const rig = makeRig({ loops, agentDir, projectDir, now: () => clock, wakes });
    const scope = { cwd: projectDir, sessionId: "s1" };
    await rig.runtime.attach(scope);
    await rig.runtime.listen({ ...scope, id: "l1" });

    rig.emit({ key: "first" });
    await waitFor(
      "first recorded",
      async () => (await rig.runtime.wakeHistory(scope, "presence")).length >= 1,
    );
    await writeFile(wakeHistoryPath(agentDir, "presence"), "{not json");
    clock += MIN_FIRE_GAP_MS;
    rig.emit({ key: "after-corrupt" });
    await waitFor(
      "corrupt history does not stop the wake",
      async () =>
        loops.calls.length === 2 &&
        (await rig.runtime.wakeHistory(scope, "presence")).some(
          (entry) => entry.key === "after-corrupt",
        ),
    );
    let entries = await rig.runtime.wakeHistory(scope, "presence");
    expect(entries).toHaveLength(1);
    expect(entries[0]?.key).toBe("after-corrupt");
    expect(entries[0]?.outcomes).toEqual([{ loopId: "l1", outcome: "woke" }]);

    await rig.runtime.unlisten({ ...scope, id: "l1" });
    clock += MIN_FIRE_GAP_MS;
    rig.emit({ key: "late" });
    await waitFor(
      "late emit recorded as dropped",
      async () => (await rig.runtime.wakeHistory(scope, "presence")).length >= 2,
    );
    entries = await rig.runtime.wakeHistory(scope, "presence");
    expect(entries.at(-1)).toMatchObject({
      key: "late",
      outcomes: [{ loopId: "", outcome: "dropped" }],
    });
    expect(loops.calls).toHaveLength(2);
  });

  it("updates pending history entries to merged when a catch-up delivers several keys", async () => {
    const temp = await makeTempDir();
    cleanup.push(temp.dispose);
    const agentDir = `${temp.path}/agent`;
    const projectDir = `${temp.path}/project`;
    await mkdir(agentDir, { recursive: true });
    await mkdir(projectDir, { recursive: true });
    const loops = new FakeLoopStore();
    loops.add("l1");
    let clock = 1_000_000;
    const wakes = {
      busy: true,
      isBusy() {
        return this.busy;
      },
      flush: async () => undefined,
    };
    const rig = makeRig({ loops, agentDir, projectDir, now: () => clock, wakes });
    const scope = { cwd: projectDir, sessionId: "s1" };
    await rig.runtime.attach(scope);
    await rig.runtime.listen({ ...scope, id: "l1" });

    rig.emit({ key: "p1" });
    rig.emit({ key: "p2" });
    await waitFor(
      "two pending entries recorded",
      async () => (await rig.runtime.wakeHistory(scope, "presence")).length >= 2,
    );
    let entries = await rig.runtime.wakeHistory(scope, "presence");
    expect(entries.map((entry) => entry.outcomes)).toEqual([
      [{ loopId: "l1", outcome: "pending" }],
      [{ loopId: "l1", outcome: "pending" }],
    ]);
    expect(loops.tasks.get("l1")?.pendingWakeCount).toBe(2);

    wakes.busy = false;
    clock += MIN_FIRE_GAP_MS;
    await rig.runtime.settled();
    entries = await rig.runtime.wakeHistory(scope, "presence");
    expect(entries.map((entry) => entry.outcomes)).toEqual([
      [{ loopId: "l1", outcome: "merged" }],
      [{ loopId: "l1", outcome: "merged" }],
    ]);
    expect(loops.calls).toHaveLength(1);
    expect(loops.calls[0]?.keys).toEqual(["p1", "p2"]);
  });
});
