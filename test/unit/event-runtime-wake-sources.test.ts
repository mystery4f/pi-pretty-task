/**
 * Event runtime's panel listing: discovered sources without their handles, plus
 * live listeners after presence cleanup drops records whose process is gone.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  LoadedWakeSource,
  WAKE_DETAIL_MAX_CHARS,
  WAKE_TRUNCATED_MARKER,
  type WakeSource,
  type WakeSourceContextController,
  type WakeSourcesSnapshot,
} from "../../src/sources/index.js";
import {
  readWakePresence,
  wakePresenceDirectory,
  wakePresencePath,
  writeWakePresence,
} from "../../src/sources/presence.js";
import { EventRuntime } from "../../src/tasks/loop/event-runtime.js";
import type { LoopTasks } from "../../src/tasks/loop/loop-tasks.js";
import type { WakeDesk } from "../../src/tasks/loop/wake-desk.js";
import { makeTempDir } from "../support/processes.js";

describe("EventRuntime.wakeSources", () => {
  it("lists sources and drops dead listeners through the liveness cleanup", async () => {
    const temp = await makeTempDir();
    try {
      const snapshot = {
        entries: [
          {
            id: "presence",
            layer: "user",
            file: "/home/me/.pi/sources/presence.ts",
            status: "loaded",
            describe: "tab presence",
            handle: { watch: () => undefined },
          },
          {
            layer: "project",
            file: "/work/.pi/sources/browser.ts",
            status: "pending",
            reason: "untrusted source",
            code: "trust-required",
          },
        ],
        loaded: [],
        pending: [],
        skipped: [],
      } as unknown as WakeSourcesSnapshot;
      const runtime = new EventRuntime({
        loops: { list: async () => [] } as unknown as LoopTasks,
        wakes: {} as WakeDesk,
        agentDir: temp.path,
        loadSources: async () => snapshot,
      });
      await mkdir(wakePresenceDirectory(temp.path), { recursive: true });
      await writeWakePresence(temp.path, {
        sessionId: "live-session",
        pid: process.pid,
        sourceId: "presence",
      });
      await writeWakePresence(temp.path, {
        sessionId: "dead-session",
        pid: 2_147_483_647,
        sourceId: "presence",
      });

      const state = await runtime.wakeSources({ cwd: "/work", sessionId: "live-session" });

      expect(state.sources).toEqual([
        {
          id: "presence",
          layer: "user",
          file: "/home/me/.pi/sources/presence.ts",
          status: "loaded",
          describe: "tab presence",
        },
        {
          layer: "project",
          file: "/work/.pi/sources/browser.ts",
          status: "pending",
          code: "trust-required",
          reason: "untrusted source",
        },
      ]);
      expect(state.sources.some((source) => "handle" in source)).toBe(false);
      expect(state.listeners).toEqual([
        { sessionId: "live-session", pid: process.pid, sourceId: "presence" },
      ]);
      expect(existsSync(wakePresencePath(temp.path, "presence", "dead-session"))).toBe(false);
      expect(await readWakePresence(temp.path)).toHaveLength(1);
    } finally {
      await temp.dispose();
    }
  });
});

function loadedSource(source: WakeSource): LoadedWakeSource {
  return new LoadedWakeSource({
    source,
    layer: "user",
    context: {} as never,
    now: () => 0,
    log: () => undefined,
  });
}

function runtimeWith(sources: readonly LoadedWakeSource[]): EventRuntime {
  const snapshot = {
    entries: [],
    loaded: sources,
    pending: [],
    skipped: [],
  } as unknown as WakeSourcesSnapshot;
  return new EventRuntime({
    loops: { list: async () => [] } as unknown as LoopTasks,
    wakes: {} as WakeDesk,
    agentDir: "/unused-agent",
    loadSources: async () => snapshot,
  });
}

describe("EventRuntime.fetchWakeDetail", () => {
  it("returns sync and async details, serializing objects and bounding oversized text", async () => {
    const sync = loadedSource({
      id: "sync",
      watch() {},
      stop() {},
      fetchDetail(key: string) {
        if (key === "obj") return { title: "hi" };
        if (key === "big") return "x".repeat(WAKE_DETAIL_MAX_CHARS + 10);
        return "plain";
      },
    });
    const asynchronous = loadedSource({
      id: "async",
      watch() {},
      stop() {},
      async fetchDetail(key: string) {
        return key === "ok" ? "async text" : undefined;
      },
    });
    const runtime = runtimeWith([sync, asynchronous]);
    const scope = { cwd: "/work", sessionId: "session-detail" };

    expect(await runtime.fetchWakeDetail(scope, "sync", "plain")).toEqual({
      source: "sync",
      key: "plain",
      payload: "plain",
      truncated: false,
    });
    const object = await runtime.fetchWakeDetail(scope, "sync", "obj");
    expect(object.payload).toBe(JSON.stringify({ title: "hi" }, null, 2));
    expect(object.truncated).toBe(false);
    const big = await runtime.fetchWakeDetail(scope, "sync", "big");
    expect(big.truncated).toBe(true);
    expect(Array.from(big.payload).length).toBe(WAKE_DETAIL_MAX_CHARS);
    expect(big.payload.endsWith(WAKE_TRUNCATED_MARKER)).toBe(true);
    expect((await runtime.fetchWakeDetail(scope, "async", "ok")).payload).toBe("async text");
  });

  it("explains missing sources, missing fetchDetail, unknown keys and fetch failures", async () => {
    const sync = loadedSource({
      id: "sync",
      watch() {},
      stop() {},
      fetchDetail(key: string) {
        if (key === "throws") throw new Error("offline");
        if (key === "bigint") return 1n;
        return undefined;
      },
    });
    const noDetail = loadedSource({ id: "nodetail", watch() {}, stop() {} });
    const runtime = runtimeWith([sync, noDetail]);
    const scope = { cwd: "/work", sessionId: "session-detail-errors" };

    await expect(runtime.fetchWakeDetail(scope, "missing", "k")).rejects.toThrow(
      /not loaded in this session; loaded sources: sync, nodetail/,
    );
    await expect(runtime.fetchWakeDetail(scope, "nodetail", "k")).rejects.toThrow(
      /does not support fetchDetail/,
    );
    await expect(runtime.fetchWakeDetail(scope, "sync", " \n ")).rejects.toThrow(
      /non-empty string/,
    );
    await expect(runtime.fetchWakeDetail(scope, "sync", "unknown")).rejects.toThrow(
      /no detail for unknown key "unknown"/,
    );
    await expect(runtime.fetchWakeDetail(scope, "sync", "throws")).rejects.toThrow(
      /failed to fetch detail for key "throws": offline/,
    );
    await expect(runtime.fetchWakeDetail(scope, "sync", "bigint")).rejects.toThrow(
      /could not be serialized/,
    );
  });
});

describe("EventRuntime watch listing", () => {
  it("lists a watched source as a local watch in bus-off mode", async () => {
    const temp = await makeTempDir();
    try {
      const probe = probeSource("mail");
      const loops = loopStore([{ id: "loop-a", source: "mail" }]);
      const runtime = abortRuntime(loops, temp.path, [
        snapshotWith([runtimeHandle(probe.source, "v1")]),
      ]);
      const scope = { cwd: temp.path, sessionId: "watch-list" };
      try {
        expect((await runtime.wakeSources(scope)).watches).toBeUndefined();
        await runtime.listen({ ...scope, id: "loop-a" });
        expect((await runtime.wakeSources(scope)).watches).toEqual([
          { sourceId: "mail", mode: "local" },
        ]);
      } finally {
        await runtime.shutdown();
      }
    } finally {
      await temp.dispose();
    }
  });
});

function probeSource(id: string) {
  const signals: AbortSignal[] = [];
  let stops = 0;
  const source: WakeSource = {
    id,
    watch(_emit, signal) {
      if (signal !== undefined) signals.push(signal);
    },
    stop() {
      stops += 1;
    },
  };
  return { source, signals, stopCount: () => stops };
}

function runtimeHandle(source: WakeSource, hash: string): LoadedWakeSource {
  const context = {
    disposeTimers: () => undefined,
    dispose: () => undefined,
    flushState: async () => undefined,
    reloadState: async () => undefined,
  } as unknown as WakeSourceContextController;
  return new LoadedWakeSource({
    source,
    layer: "user",
    file: `/sources/${source.id}.ts`,
    hash,
    context,
    now: () => 0,
    log: () => undefined,
  });
}

function snapshotWith(loaded: readonly LoadedWakeSource[]): WakeSourcesSnapshot {
  return {
    entries: [],
    loaded,
    pending: [],
    skipped: [],
    notices: [],
    dependencies: [],
  } as unknown as WakeSourcesSnapshot;
}

interface LoopFixture {
  readonly id: string;
  readonly source: string;
  readonly listening?: boolean;
}

function loopStore(entries: readonly LoopFixture[]): LoopTasks {
  const fixtures = entries.map((entry) => ({
    id: entry.id,
    source: entry.source,
    listening: entry.listening ?? false,
  }));
  const viewOf = (fixture: (typeof fixtures)[number]) => ({
    task: {
      id: fixture.id,
      kind: "event-loop" as const,
      name: fixture.id,
      status: "running" as const,
      listening: fixture.listening,
      trigger: { source: fixture.source },
      fires: 0,
      prompt: "watch",
      iterations: [],
    },
  });
  const find = (id: string) => fixtures.find((fixture) => fixture.id === id);
  return {
    list: async () => fixtures.map(viewOf),
    get: async (_scope: unknown, id: string) => {
      const fixture = find(id);
      return fixture === undefined ? undefined : viewOf(fixture);
    },
    setListening: async (scope: { readonly id: string }, listening: boolean) => {
      const fixture = find(scope.id);
      if (fixture === undefined) return undefined;
      fixture.listening = listening;
      return viewOf(fixture);
    },
  } as unknown as LoopTasks;
}

function abortRuntime(
  loops: LoopTasks,
  agentDir: string,
  snapshots: readonly WakeSourcesSnapshot[],
): EventRuntime {
  let index = 0;
  return new EventRuntime({
    loops,
    wakes: {} as WakeDesk,
    agentDir,
    loadSources: async () => {
      const snapshot = snapshots[index] ?? snapshotWith([]);
      index += 1;
      return snapshot;
    },
  });
}

describe("EventRuntime watch abort signal", () => {
  it("aborts only when the last listener unlistens", async () => {
    const temp = await makeTempDir();
    try {
      const probe = probeSource("mail");
      const handle = runtimeHandle(probe.source, "v1");
      const loops = loopStore([
        { id: "loop-a", source: "mail" },
        { id: "loop-b", source: "mail" },
      ]);
      const runtime = abortRuntime(loops, temp.path, [snapshotWith([handle])]);
      const scope = { cwd: temp.path, sessionId: "abort-listen" };
      try {
        await runtime.listen({ ...scope, id: "loop-a" });
        expect(probe.signals).toHaveLength(1);
        expect(probe.signals[0]?.aborted).toBe(false);

        await runtime.listen({ ...scope, id: "loop-b" });
        expect(probe.signals).toHaveLength(1);

        await runtime.unlisten({ ...scope, id: "loop-a" });
        expect(probe.signals[0]?.aborted).toBe(false);
        expect(probe.stopCount()).toBe(0);

        await runtime.unlisten({ ...scope, id: "loop-b" });
        expect(probe.signals[0]?.aborted).toBe(true);
        expect(probe.stopCount()).toBe(1);
      } finally {
        await runtime.shutdown();
      }
    } finally {
      await temp.dispose();
    }
  });

  it("aborts the old signal on reload changes and removals and starts a fresh signal", async () => {
    const temp = await makeTempDir();
    try {
      const oldProbe = probeSource("mail");
      const newProbe = probeSource("mail");
      const oldHandle = runtimeHandle(oldProbe.source, "v1");
      const newHandle = runtimeHandle(newProbe.source, "v2");
      const loops = loopStore([{ id: "loop-a", source: "mail", listening: true }]);
      const runtime = abortRuntime(loops, temp.path, [
        snapshotWith([oldHandle]),
        snapshotWith([newHandle]),
        snapshotWith([]),
      ]);
      const scope = { cwd: temp.path, sessionId: "abort-reload" };
      try {
        await runtime.attach(scope);
        expect(oldProbe.signals).toHaveLength(1);
        expect(oldProbe.signals[0]?.aborted).toBe(false);

        const changed = await runtime.reload(scope);
        expect(changed.changed).toEqual(["mail"]);
        expect(oldProbe.signals[0]?.aborted).toBe(true);
        expect(oldProbe.stopCount()).toBe(1);
        expect(newProbe.signals).toHaveLength(1);
        expect(newProbe.signals[0]?.aborted).toBe(false);

        const removed = await runtime.reload(scope);
        expect(removed.removed).toEqual(["mail"]);
        expect(newProbe.signals[0]?.aborted).toBe(true);
        expect(newProbe.stopCount()).toBe(1);
      } finally {
        await runtime.shutdown();
      }
    } finally {
      await temp.dispose();
    }
  });

  it("aborts every watch signal on shutdown", async () => {
    const temp = await makeTempDir();
    try {
      const probe = probeSource("mail");
      const handle = runtimeHandle(probe.source, "v1");
      const loops = loopStore([{ id: "loop-a", source: "mail", listening: true }]);
      const runtime = abortRuntime(loops, temp.path, [snapshotWith([handle])]);
      await runtime.attach({ cwd: temp.path, sessionId: "abort-shutdown" });
      expect(probe.signals).toHaveLength(1);
      expect(probe.signals[0]?.aborted).toBe(false);

      await runtime.shutdown();
      expect(probe.signals[0]?.aborted).toBe(true);
      expect(probe.stopCount()).toBe(1);
    } finally {
      await temp.dispose();
    }
  });
});

describe("EventRuntime exclusive source hint", () => {
  it("lists exclusive only when the loaded source declared it", async () => {
    const temp = await makeTempDir();
    try {
      const exclusive = loadedSource({ id: "port", exclusive: true, watch() {}, stop() {} });
      const shared = loadedSource({ id: "shared", watch() {}, stop() {} });
      const snapshot = {
        entries: [
          { id: "port", layer: "user", status: "loaded", exclusive: true, handle: exclusive },
          { id: "shared", layer: "user", status: "loaded", handle: shared },
        ],
        loaded: [exclusive, shared],
        pending: [],
        skipped: [],
        notices: [],
        dependencies: [],
      } as unknown as WakeSourcesSnapshot;
      const runtime = new EventRuntime({
        loops: { list: async () => [] } as unknown as LoopTasks,
        wakes: {} as WakeDesk,
        agentDir: temp.path,
        loadSources: async () => snapshot,
      });
      const state = await runtime.wakeSources({ cwd: "/work", sessionId: "mine0000" });
      expect(state.sources).toEqual([
        { id: "port", layer: "user", status: "loaded", exclusive: true },
        { id: "shared", layer: "user", status: "loaded" },
      ]);
      expect("exclusive" in (state.sources[1] ?? {})).toBe(false);
    } finally {
      await temp.dispose();
    }
  });

  it("returns the shared wording for one or several other sessions and ignores this session", async () => {
    const temp = await makeTempDir();
    try {
      const runtime = new EventRuntime({
        loops: { list: async () => [] } as unknown as LoopTasks,
        wakes: {} as WakeDesk,
        agentDir: temp.path,
        loadSources: async () =>
          snapshotWith([
            runtimeHandle({ id: "port", exclusive: true, watch() {}, stop() {} }, "v1"),
          ]),
      });
      const scope = { cwd: "/work", sessionId: "mine0000" };
      await writeWakePresence(temp.path, {
        sessionId: "other1234-x",
        pid: process.pid,
        sourceId: "port",
      });
      expect(await runtime.wakeExclusiveNotice(scope, "port")).toBe(
        'exclusive wake source "port": another session is already listening (@other1); listening is still allowed (not blocked)',
      );
      await writeWakePresence(temp.path, {
        sessionId: "other2222-y",
        pid: process.pid,
        sourceId: "port",
      });
      expect(await runtime.wakeExclusiveNotice(scope, "port")).toBe(
        'exclusive wake source "port": other sessions are already listening (@other1, @other2); listening is still allowed (not blocked)',
      );
      await writeWakePresence(temp.path, {
        sessionId: "mine0000",
        pid: process.pid,
        sourceId: "own",
      });
      const ownRuntime = new EventRuntime({
        loops: { list: async () => [] } as unknown as LoopTasks,
        wakes: {} as WakeDesk,
        agentDir: temp.path,
        loadSources: async () =>
          snapshotWith([
            runtimeHandle({ id: "own", exclusive: true, watch() {}, stop() {} }, "v1"),
          ]),
      });
      expect(await ownRuntime.wakeExclusiveNotice(scope, "own")).toBeUndefined();
      expect(await runtime.wakeExclusiveNotice(scope, "missing")).toBeUndefined();
      const sharedRuntime = new EventRuntime({
        loops: { list: async () => [] } as unknown as LoopTasks,
        wakes: {} as WakeDesk,
        agentDir: temp.path,
        loadSources: async () =>
          snapshotWith([runtimeHandle({ id: "port", watch() {}, stop() {} }, "v1")]),
      });
      expect(await sharedRuntime.wakeExclusiveNotice(scope, "port")).toBeUndefined();
    } finally {
      await temp.dispose();
    }
  });

  it("prunes dead listeners, swallows presence read errors and still listens on conflict", async () => {
    const temp = await makeTempDir();
    try {
      const scope = { cwd: "/work", sessionId: "mine0000" };
      await writeWakePresence(temp.path, {
        sessionId: "dead1234",
        pid: 2_147_483_647,
        sourceId: "port",
      });
      const makeRuntime = (agentDir: string, loops: LoopTasks) =>
        new EventRuntime({
          loops,
          wakes: {} as WakeDesk,
          agentDir,
          loadSources: async () =>
            snapshotWith([
              runtimeHandle({ id: "port", exclusive: true, watch() {}, stop() {} }, "v1"),
            ]),
        });
      const runtime = makeRuntime(temp.path, { list: async () => [] } as unknown as LoopTasks);
      expect(await runtime.wakeExclusiveNotice(scope, "port")).toBeUndefined();
      expect(existsSync(wakePresencePath(temp.path, "port", "dead1234"))).toBe(false);

      const blocker = join(temp.path, "not-a-dir");
      await writeFile(blocker, "x");
      const unreadable = makeRuntime(blocker, { list: async () => [] } as unknown as LoopTasks);
      expect(await unreadable.wakeExclusiveNotice(scope, "port")).toBeUndefined();

      await writeWakePresence(temp.path, {
        sessionId: "other1234",
        pid: process.pid,
        sourceId: "port",
      });
      const loops = loopStore([{ id: "loop-a", source: "port" }]);
      const listening = makeRuntime(temp.path, loops);
      const view = await listening.listen({ ...scope, id: "loop-a" });
      expect(view?.task.kind).toBe("event-loop");
      if (view?.task.kind === "event-loop") expect(view.task.listening).toBe(true);
      expect(await listening.wakeExclusiveNotice(scope, "port")).toContain(
        "another session is already listening (@other1)",
      );
      expect(
        (await readWakePresence(temp.path)).some(
          (record) => record.sessionId === "mine0000" && record.sourceId === "port",
        ),
      ).toBe(true);
      await listening.shutdown();
    } finally {
      await temp.dispose();
    }
  });
});
