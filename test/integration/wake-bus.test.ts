/**
 * End-to-end wake bus (ADR-0064): a real detached daemon on a real socket, real
 * TypeScript wake sources, two session runtimes sharing one watch, exclusive
 * claims and project-root isolation.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WakeBusClient, type WakeBusClientError } from "../../src/sources/bus/index.js";
import {
  canonicalProjectRoot,
  projectWakeSourcesDirectory,
  readBusMetadata,
  resolveBusEndpoint,
  sessionBusCursorFile,
  trustSourceFile,
  userWakeSourcesDirectory,
  wakeSourceTrustFile,
} from "../../src/sources/index.js";
import type { EventLoopTask } from "../../src/tasks/base/task.js";
import { EventRuntime } from "../../src/tasks/loop/event-runtime.js";
import { type LoopTaskView, MIN_FIRE_GAP_MS } from "../../src/tasks/loop/loop-tasks.js";
import type { WakeDesk } from "../../src/tasks/loop/wake-desk.js";
import { makeTempDir, waitFor } from "../support/processes.js";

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
  lastEventAt?: number;
}

class FakeLoopStore {
  readonly tasks = new Map<string, FakeTask>();
  readonly calls: Array<{ id: string; keys: readonly string[] }> = [];

  add(id: string, sourceId: string): void {
    this.tasks.set(id, {
      id,
      kind: "event-loop",
      name: id,
      status: "running",
      listening: false,
      fires: 0,
      trigger: { source: sourceId },
      prompt: "react",
      iterations: [],
    });
  }

  view(id: string): LoopTaskView | undefined {
    const task = this.tasks.get(id);
    return task === undefined ? undefined : { task: task as unknown as EventLoopTask };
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
    keys: readonly string[];
    window: readonly string[];
    lastEventAt: number;
  }): Promise<LoopTaskView | undefined> {
    const task = this.tasks.get(input.id);
    if (task === undefined) return undefined;
    this.calls.push({ id: input.id, keys: [...input.keys] });
    task.dedupeWindow = [...input.window];
    task.lastEventAt = input.lastEventAt;
    task.fires += 1;
    return this.view(input.id);
  }

  async recordEventSuspend(input: {
    id: string;
    window: readonly string[];
    lastEventAt: number;
  }): Promise<LoopTaskView | undefined> {
    const task = this.tasks.get(input.id);
    if (task === undefined) return undefined;
    task.dedupeWindow = [...input.window];
    task.lastEventAt = input.lastEventAt;
    return this.view(input.id);
  }
}

const cleanup: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanup.length > 0) await cleanup.pop()?.();
});

const wakes = {
  busy: false,
  isBusy() {
    return this.busy;
  },
  async flush() {
    return undefined;
  },
};

function ticksSource(): string {
  return `import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
export default (ctx) => {
  let seen = 0;
  return {
    id: "ticks",
    describe: "tick test source",
    fetchDetail(key) {
      return \`detail:\${key}\`;
    },
    watch(emit) {
      appendFileSync(join(ctx.dir, "watch-starts.log"), "start\\n");
      ctx.poll(20, () => {
        let keys = [];
        try {
          keys = readFileSync(join(ctx.dir, "control.txt"), "utf8").trim().split("\\n").filter(Boolean);
        } catch {}
        while (seen < keys.length) {
          const key = keys[seen];
          seen += 1;
          if (key) emit({ key, at: Date.now(), payload: { secret: "payload" } });
        }
      });
    },
    stop() {},
  };
};
`;
}

function exclusiveSource(): string {
  return `import { appendFileSync } from "node:fs";
import { join } from "node:path";
export default (ctx) => ({
  id: "lockme",
  exclusive: true,
  watch() {
    appendFileSync(join(ctx.dir, "lock-starts.log"), "start\\n");
  },
  stop() {},
});
`;
}

function makeRuntime(options: {
  agentDir: string;
  projectDir: string;
  loops: FakeLoopStore;
  sessionId: string;
  now?: () => number;
}): EventRuntime {
  const runtime = new EventRuntime({
    loops: options.loops as never,
    wakes: wakes as unknown as WakeDesk,
    agentDir: options.agentDir,
    projectDir: options.projectDir,
    wakeBusEnabled: true,
    ...(options.now === undefined ? {} : { now: options.now }),
  });
  cleanup.push(() => runtime.shutdown());
  return runtime;
}

async function stopDaemon(agentDir: string): Promise<void> {
  const paths = resolveBusEndpoint(agentDir);
  const metadata = await readBusMetadata(paths);
  if (metadata === undefined) return;
  try {
    process.kill(metadata.pid, "SIGTERM");
  } catch {
    return;
  }
  await waitFor("bus daemon stopped", async () => (await readBusMetadata(paths)) === undefined);
}

describe("wake bus integration", () => {
  it("shares one watch across sessions, keeps per-session cursors and merges history", {
    timeout: 30_000,
  }, async () => {
    const temp = await makeTempDir();
    cleanup.push(temp.dispose);
    const agentDir = join(temp.path, "agent");
    const projectDir = join(temp.path, "project");
    await mkdir(userWakeSourcesDirectory(agentDir), { recursive: true });
    await mkdir(projectDir, { recursive: true });
    const sourceFile = join(userWakeSourcesDirectory(agentDir), "ticks.ts");
    await writeFile(sourceFile, ticksSource());
    cleanup.push(() => stopDaemon(agentDir));

    let clock = 1_000_000;
    const loopsA = new FakeLoopStore();
    loopsA.add("a1", "ticks");
    const loopsB = new FakeLoopStore();
    loopsB.add("b1", "ticks");
    const runtimeA = makeRuntime({
      agentDir,
      projectDir,
      loops: loopsA,
      sessionId: "session-a",
      now: () => clock,
    });
    const runtimeB = makeRuntime({
      agentDir,
      projectDir,
      loops: loopsB,
      sessionId: "session-b",
      now: () => clock,
    });
    const scopeA = { cwd: projectDir, sessionId: "session-a" };
    const scopeB = { cwd: projectDir, sessionId: "session-b" };

    await runtimeA.attach(scopeA);
    await runtimeB.attach(scopeB);
    await runtimeA.listen({ ...scopeA, id: "a1" });
    await runtimeB.listen({ ...scopeB, id: "b1" });

    const control = join(userWakeSourcesDirectory(agentDir), "control.txt");
    await waitFor("both sessions subscribed", async () => {
      const state = await runtimeA.wakeSources(scopeA);
      return state.busStatuses?.[0]?.subscribers === 2;
    });
    await appendFile(control, "k1\n");
    await waitFor(
      "both sessions woke on k1",
      () =>
        loopsA.calls.some((call) => call.keys.includes("k1")) &&
        loopsB.calls.some((call) => call.keys.includes("k1")),
    );

    const starts = (
      await readFile(join(userWakeSourcesDirectory(agentDir), "watch-starts.log"), "utf8")
    )
      .trim()
      .split("\n");
    expect(starts).toHaveLength(1);

    const state = await runtimeA.wakeSources(scopeA);
    expect(state.busStatuses?.[0]).toMatchObject({ sourceId: "ticks", subscribers: 2 });
    expect(state.watches).toEqual([{ sourceId: "ticks", mode: "bus" }]);

    await waitFor("history merged for both sessions", async () => {
      const entries = await runtimeA.wakeHistory(scopeA, "ticks");
      const shared = entries.find((entry) => entry.key === "k1");
      return (
        shared?.outcomes.some((outcome) => outcome.loopId === "a1") === true &&
        shared?.outcomes.some((outcome) => outcome.loopId === "b1") === true
      );
    });
    const history = await runtimeA.wakeHistory(scopeA, "ticks");
    expect(JSON.stringify(history)).not.toContain("secret");
    expect(await runtimeA.fetchWakeDetail(scopeA, "ticks", "k1")).toEqual({
      source: "ticks",
      key: "k1",
      payload: "detail:k1",
      truncated: false,
    });

    const hasCursor = async (file: string): Promise<boolean> => {
      try {
        const parsed = JSON.parse(await readFile(file, "utf8")) as {
          version?: unknown;
          cursors?: Record<string, unknown>;
        };
        return (
          parsed.version === 1 &&
          parsed.cursors !== undefined &&
          Object.keys(parsed.cursors).length > 0
        );
      } catch {
        return false;
      }
    };
    await waitFor("cursor files written", async () => {
      const fileA = sessionBusCursorFile(projectDir, "session-a");
      const fileB = sessionBusCursorFile(projectDir, "session-b");
      return (await hasCursor(fileA)) && (await hasCursor(fileB));
    });

    clock += MIN_FIRE_GAP_MS;
    await appendFile(control, "k2\n");
    await waitFor(
      "both sessions woke on k2",
      () =>
        loopsA.calls.some((call) => call.keys.includes("k2")) &&
        loopsB.calls.some((call) => call.keys.includes("k2")),
    );
    await runtimeA.unlisten({ ...scopeA, id: "a1" });
    clock += MIN_FIRE_GAP_MS;
    await appendFile(control, "k3\n");
    await waitFor("B continues after A leaves", () =>
      loopsB.calls.some((call) => call.keys.includes("k3")),
    );
    expect(loopsA.calls.some((call) => call.keys.includes("k3"))).toBe(false);
    const beforeRestart = await readBusMetadata(resolveBusEndpoint(agentDir));
    expect(beforeRestart?.pid).toBeGreaterThan(0);
    await stopDaemon(agentDir);
    await waitFor("bus restarted after shutdown", async () => {
      const after = await readBusMetadata(resolveBusEndpoint(agentDir));
      return after !== undefined && after.pid !== beforeRestart?.pid;
    });
    clock += MIN_FIRE_GAP_MS;
    await appendFile(control, "k4\n");
    await waitFor("B resumes after bus restart", () =>
      loopsB.calls.some((call) => call.keys.includes("k4")),
    );
    await runtimeB.shutdown();
  });

  it("enforces an exclusive claim and releases it on unlisten and disconnect", {
    timeout: 30_000,
  }, async () => {
    const temp = await makeTempDir();
    cleanup.push(temp.dispose);
    const agentDir = join(temp.path, "agent");
    const projectDir = join(temp.path, "project");
    await mkdir(userWakeSourcesDirectory(agentDir), { recursive: true });
    await mkdir(projectDir, { recursive: true });
    await writeFile(join(userWakeSourcesDirectory(agentDir), "lockme.ts"), exclusiveSource());
    cleanup.push(() => stopDaemon(agentDir));

    const loopsA = new FakeLoopStore();
    loopsA.add("a1", "lockme");
    const loopsB = new FakeLoopStore();
    loopsB.add("b1", "lockme");
    const runtimeA = makeRuntime({ agentDir, projectDir, loops: loopsA, sessionId: "session-a" });
    const runtimeB = makeRuntime({ agentDir, projectDir, loops: loopsB, sessionId: "session-b" });
    const scopeA = { cwd: projectDir, sessionId: "session-a" };
    const scopeB = { cwd: projectDir, sessionId: "session-b" };
    await runtimeA.attach(scopeA);
    await runtimeB.attach(scopeB);

    await runtimeA.listen({ ...scopeA, id: "a1" });
    await expect(runtimeB.listen({ ...scopeB, id: "b1" })).rejects.toThrow(
      /already claimed by session @sessio/,
    );
    expect(loopsB.tasks.get("b1")?.listening).toBe(false);

    const state = await runtimeA.wakeSources(scopeA);
    expect(state.busStatuses?.[0]).toMatchObject({
      sourceId: "lockme",
      exclusive: true,
      subscribers: 1,
      claim: { sessionId: "session-a" },
    });

    await runtimeA.unlisten({ ...scopeA, id: "a1" });
    await runtimeB.listen({ ...scopeB, id: "b1" });
    expect(loopsB.tasks.get("b1")?.listening).toBe(true);

    await runtimeB.shutdown();
    const loopsC = new FakeLoopStore();
    loopsC.add("c1", "lockme");
    const runtimeC = makeRuntime({ agentDir, projectDir, loops: loopsC, sessionId: "session-c" });
    const scopeC = { cwd: projectDir, sessionId: "session-c" };
    await runtimeC.attach(scopeC);
    await runtimeC.listen({ ...scopeC, id: "c1" });
    expect(loopsC.tasks.get("c1")?.listening).toBe(true);
  });

  it("rejects a project instance from another project root", { timeout: 20_000 }, async () => {
    const temp = await makeTempDir();
    cleanup.push(temp.dispose);
    const agentDir = join(temp.path, "agent");
    const projectA = join(temp.path, "project-a");
    const projectB = join(temp.path, "project-b");
    await mkdir(projectWakeSourcesDirectory(projectA), { recursive: true });
    await mkdir(projectB, { recursive: true });
    const projectFile = join(projectWakeSourcesDirectory(projectA), "proj.ts");
    await writeFile(projectFile, `export default () => ({ id: "proj", watch() {}, stop() {} });\n`);
    await trustSourceFile(wakeSourceTrustFile(agentDir), projectFile);
    cleanup.push(() => stopDaemon(agentDir));

    const clientA = new WakeBusClient({
      agentDir,
      sessionId: "session-a",
      projectDir: projectA,
    });
    const clientB = new WakeBusClient({
      agentDir,
      sessionId: "session-b",
      projectDir: projectB,
    });
    cleanup.push(() => clientA.stop());
    cleanup.push(() => clientB.stop());
    expect(await clientA.start()).toBe("connected");
    expect(await clientB.start()).toBe("connected");
    const rootA = await canonicalProjectRoot(projectA);
    const location = {
      layer: "project" as const,
      projectRoot: rootA,
      file: projectFile,
      sourceId: "proj",
    };
    const handle = await clientA.subscribe(location, { handlers: { onEvent() {} } });
    expect(handle.instanceKey).toMatch(/^[0-9a-f]{64}$/);
    await expect(clientB.subscribe(location, { handlers: { onEvent() {} } })).rejects.toMatchObject(
      {
        code: "cross-project",
      } satisfies Partial<WakeBusClientError>,
    );
    await handle.unsubscribe();
  });
});
