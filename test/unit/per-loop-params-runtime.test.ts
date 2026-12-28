/**
 * ADR-0059 runtime behaviour: event loops with params listen to separate source
 * instances, share one watch per canonical instance, ref-count unlisten, keep
 * dedupe per loop, carry presence per instance and survive reload per instance.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  canonicalWakeParams,
  readWakePresence,
  SourceStateStore,
  sourceStatePath,
  userWakeSourcesDirectory,
} from "../../src/sources/index.js";
import type { EventLoopTask } from "../../src/tasks/base/task.js";
import { EventRuntime } from "../../src/tasks/loop/event-runtime.js";
import type { LoopTaskView } from "../../src/tasks/loop/loop-tasks.js";
import type { WakeDesk } from "../../src/tasks/loop/wake-desk.js";
import { createHarness, resultText } from "../support/extension-harness.js";
import { makeTempDir, waitFor } from "../support/processes.js";

const cleanup: Array<() => Promise<void>> = [];
const markers: string[] = [];

afterEach(async () => {
  for (const key of markers.splice(0)) delete (globalThis as Record<string, unknown>)[key];
  while (cleanup.length > 0) await cleanup.pop()?.();
});

interface Registry {
  events: string[];
  emits: Record<string, (event: { key: string; payload?: unknown }) => void>;
}

async function setup() {
  const root = await makeTempDir();
  cleanup.push(() => root.dispose());
  const agentDir = join(root.path, "agent");
  const projectDir = join(root.path, "project");
  await mkdir(userWakeSourcesDirectory(agentDir), { recursive: true });
  await mkdir(join(projectDir, ".pi"), { recursive: true });
  const markerKey = `__piPrettyTaskParamsRuntime_${String(Math.random()).slice(2)}`;
  (globalThis as Record<string, unknown>)[markerKey] = { events: [], emits: {} } satisfies Registry;
  markers.push(markerKey);
  const registry = () => (globalThis as Record<string, unknown>)[markerKey] as Registry;
  return {
    root,
    agentDir,
    projectDir,
    markerKey,
    registry,
    sourcePath: join(userWakeSourcesDirectory(agentDir), "multi.ts"),
    scope: { cwd: projectDir, sessionId: "s1" },
  };
}

function sourceText(markerKey: string, version: string, failTag?: string): string {
  const key = JSON.stringify(markerKey);
  const failBranch =
    failTag === undefined
      ? ""
      : `if (ctx.params?.tag === ${JSON.stringify(failTag)}) throw new Error("factory refuses this tag");`;
  return `const reg = globalThis[${key}];
export default (ctx) => {
  ${failBranch}
  const label = ctx.params === undefined ? "none" : JSON.stringify(ctx.params);
  reg.events.push("factory:${version}:" + label);
  return {
    id: "multi",
    watch(emit) {
      reg.events.push("watch:${version}:" + label);
      reg.emits[label] = emit;
      const seen = ctx.state.get();
      ctx.state.set({ seen: (seen?.seen ?? 0) + 1, label, version: ${JSON.stringify(version)} });
    },
    stop() {
      reg.events.push("stop:${version}:" + label);
    },
  };
};\n`;
}

interface FakeTask {
  readonly id: string;
  readonly kind: "event-loop";
  name: string;
  status: string;
  listening: boolean;
  fires: number;
  trigger: { source: string };
  params?: Record<string, unknown>;
  prompt: string;
  iterations: never[];
  dedupeWindow?: string[];
  pendingWakeKeys?: string[];
  pendingWakeCount?: number;
  lastEventAt?: number;
}

class FakeLoopStore {
  readonly tasks = new Map<string, FakeTask>();
  readonly calls: Array<{ id: string; source: string; keys: readonly string[] }> = [];

  add(params: Record<string, unknown> | undefined, id: string): void {
    this.tasks.set(id, {
      id,
      kind: "event-loop",
      name: id,
      status: "running",
      listening: false,
      fires: 0,
      trigger: { source: "multi" },
      ...(params === undefined ? {} : { params }),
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

  async setListening(scope: { id: string }, listening: boolean): Promise<LoopTaskView | undefined> {
    const task = this.tasks.get(scope.id);
    if (task === undefined) return undefined;
    task.listening = listening;
    return this.view(scope.id);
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
    this.calls.push({ id: input.id, source: input.source, keys: [...input.keys] });
    task.dedupeWindow = [...input.window];
    task.lastEventAt = input.lastEventAt;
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

const wakeDesk = {
  isBusy: () => false,
  flush: async () => undefined,
} as unknown as WakeDesk;

async function settle(): Promise<void> {
  for (let i = 0; i < 4; i++) await new Promise((resolve) => setImmediate(resolve));
}

describe("per-loop params event runtime", () => {
  it("shares one watch per canonical params instance, ref-counts unlisten, isolates instances, keeps dedupe per loop and reloads per instance", async () => {
    const scope = await setup();
    await writeFile(scope.sourcePath, sourceText(scope.markerKey, "v1"));
    const loops = new FakeLoopStore();
    loops.add({ tag: "a" }, "a1");
    loops.add({ tag: "a" }, "a2");
    loops.add({ tag: "b" }, "b1");
    loops.add(undefined, "n1");
    let clock = 1_000_000;
    const runtime = new EventRuntime({
      loops: loops as never,
      wakes: wakeDesk,
      agentDir: scope.agentDir,
      projectDir: scope.projectDir,
      now: () => clock,
    });
    cleanup.push(() => runtime.shutdown());
    const turn = { ...scope.scope };
    await runtime.attach(turn);

    await runtime.listen({ ...turn, id: "a1" });
    await runtime.listen({ ...turn, id: "a2" });
    expect(
      scope.registry().events.filter((line) => line === 'factory:v1:{"tag":"a"}'),
    ).toHaveLength(1);
    expect(scope.registry().events.filter((line) => line === 'watch:v1:{"tag":"a"}')).toHaveLength(
      1,
    );
    await runtime.listen({ ...turn, id: "b1" });
    await runtime.listen({ ...turn, id: "n1" });
    expect(scope.registry().events).toContain('watch:v1:{"tag":"b"}');
    expect(scope.registry().events).toContain("watch:v1:none");
    expect((await readWakePresence(scope.agentDir)).map((record) => record.params)).toEqual(
      expect.arrayContaining([undefined, { tag: "a" }, { tag: "b" }]),
    );
    expect(await readWakePresence(scope.agentDir)).toHaveLength(3);

    // One event on instance A reaches both A loops, neither B nor no-params.
    scope.registry().emits['{"tag":"a"}']?.({ key: "e1" });
    await waitFor("both A loops wake", () => loops.calls.length === 2);
    await settle();
    expect(loops.calls.map((call) => call.id).sort()).toEqual(["a1", "a2"]);
    expect(loops.calls.every((call) => call.source === "multi" && call.keys.join() === "e1")).toBe(
      true,
    );

    // Dedupe is per loop: preseed a1's window with e2, a2 still receives it.
    const a1 = loops.tasks.get("a1");
    if (a1 === undefined) throw new Error("missing a1");
    a1.dedupeWindow = ["e2"];
    loops.calls.splice(0);
    clock += 31_000;
    scope.registry().emits['{"tag":"a"}']?.({ key: "e2" });
    await waitFor("a2 wakes alone", () => loops.calls.length === 1);
    await settle();
    expect(loops.calls.map((call) => call.id)).toEqual(["a2"]);

    // Unlisten a1 leaves the shared watch and presence; unlisten a2 stops it.
    await runtime.unlisten({ ...turn, id: "a1" });
    expect(scope.registry().events).not.toContain('stop:v1:{"tag":"a"}');
    expect(await readWakePresence(scope.agentDir)).toHaveLength(3);
    await runtime.unlisten({ ...turn, id: "a2" });
    expect(scope.registry().events.filter((line) => line === 'stop:v1:{"tag":"a"}')).toHaveLength(
      1,
    );
    const afterUnlisten = await readWakePresence(scope.agentDir);
    expect(afterUnlisten).toHaveLength(2);
    expect(afterUnlisten.some((record) => record.params?.tag === "a")).toBe(false);

    // Reload v2 rebuilds every active instance with the same params and keeps state.
    await runtime.listen({ ...turn, id: "a1" });
    await runtime.listen({ ...turn, id: "a2" });
    a1.dedupeWindow = [];
    clock += 31_000;
    await writeFile(scope.sourcePath, sourceText(scope.markerKey, "v2"));
    const reloaded = await runtime.reload(turn);
    expect(reloaded.ok).toBe(true);
    expect(reloaded.changed).toEqual(["multi"]);
    expect(reloaded.failures).toEqual([]);
    expect([...reloaded.listening].sort()).toEqual(
      ['multi {"tag":"a"}', 'multi {"tag":"b"}', "multi"].sort(),
    );
    expect(scope.registry().events).toContain('stop:v1:{"tag":"a"}');
    expect(scope.registry().events).toContain('factory:v2:{"tag":"a"}');
    expect(scope.registry().events).toContain('watch:v2:{"tag":"a"}');
    expect(scope.registry().events).toContain('watch:v2:{"tag":"b"}');
    expect(scope.registry().events).toContain("watch:v2:none");
    await waitFor("A state flushed as v2", async () => {
      const state = new SourceStateStore(
        sourceStatePath(turn, "multi", canonicalWakeParams({ tag: "a" })),
      );
      await state.load();
      const cursor = state.get() as { seen?: unknown; version?: unknown } | undefined;
      return cursor?.seen === 3 && cursor?.version === "v2";
    });

    // A failed factory on one instance keeps only that old watch; others move on.
    await writeFile(scope.sourcePath, sourceText(scope.markerKey, "v3", "b"));
    const partial = await runtime.reload(turn);
    expect(partial.ok).toBe(true);
    expect(partial.changed).toEqual(["multi"]);
    expect(partial.kept).toEqual(['multi {"tag":"b"}']);
    expect(partial.failures.join("\n")).toContain(
      'wake source instance multi {"tag":"b"} reload failed',
    );
    expect(scope.registry().events).toContain('watch:v3:{"tag":"a"}');
    expect(scope.registry().events).not.toContain('factory:v3:{"tag":"b"}');
    // The kept B v2 watch still receives events; the A v3 watch does too.
    loops.calls.splice(0);
    clock += 31_000;
    (scope.registry().emits['{"tag":"b"}'] as (event: { key: string }) => void)({ key: "b-event" });
    (scope.registry().emits['{"tag":"a"}'] as (event: { key: string }) => void)({ key: "a-event" });
    await waitFor("kept B and new A wake", () => loops.calls.length === 3);
    await settle();
    expect(loops.calls.map((call) => call.id).sort()).toEqual(["a1", "a2", "b1"]);
  });
});

describe("create_event params tool and record", () => {
  it("normalizes parsed params, rejects invalid ones, stores canonical params and shows them in list output", async () => {
    const root = await makeTempDir();
    cleanup.push(() => root.dispose());
    const agentDir = join(root.path, "agent");
    const projectDir = join(root.path, "project");
    const turn = { cwd: projectDir, sessionId: "s1" };
    const harness = createHarness(turn, { agentDir, projectDir });
    cleanup.push(() => harness.shutdownSession(turn));
    await harness.startSession();

    const bad = await harness.call(
      "pretty_task_loop_create_event",
      { source: "multi", prompt: "go", params: { bad: undefined } },
      turn,
    );
    expect(resultText(bad)).toContain("Invalid params");

    const created = await harness.call(
      "pretty_task_loop_create_event",
      { source: "multi", prompt: "go", params: { b: 2, a: { z: 1, y: 2 } } },
      turn,
    );
    const text = resultText(created);
    expect(text).not.toContain("Invalid params");
    const details = created.details as { id: string; params?: Record<string, unknown> };
    expect(Object.keys(details.params ?? {})).toEqual(["a", "b"]);
    expect(details.params).toEqual({ a: { y: 2, z: 1 }, b: 2 });
    const listed = resultText(
      await harness.call("pretty_task_loop_list", { id: details.id }, turn),
    );
    expect(listed).toContain('params: {"a":{"y":2,"z":1},"b":2}');
    const empty = await harness.call(
      "pretty_task_loop_create_event",
      { source: "multi", prompt: "go", params: {} },
      turn,
    );
    const emptyDetails = empty.details as { params?: Record<string, unknown> };
    expect(emptyDetails.params).toEqual({});
    const plain = await harness.call(
      "pretty_task_loop_create_event",
      { source: "multi", prompt: "go" },
      turn,
    );
    expect((plain.details as { params?: unknown }).params).toBeUndefined();
  });
});
