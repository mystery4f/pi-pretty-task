/**
 * Event runtime's panel listing: discovered sources without their handles, plus
 * live listeners after presence cleanup drops records whose process is gone.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import {
  LoadedWakeSource,
  WAKE_DETAIL_MAX_CHARS,
  WAKE_TRUNCATED_MARKER,
  type WakeSource,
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
