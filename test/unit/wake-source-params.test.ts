/**
 * Per-loop wake-source params (ADR-0059): normalization, instance identity,
 * state and presence isolation, and spawning instances from a file factory.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  canonicalWakeParams,
  freezeWakeParams,
  LoadedWakeSource,
  loadWakeSources,
  normalizeWakeParams,
  readWakePresence,
  removeWakePresence,
  SourceStateStore,
  sourceStatePath,
  userWakeSourcesDirectory,
  WAKE_SOURCE_PARAMS_MAX_BYTES,
  type WakeSource,
  wakeInstanceKey,
  wakeInstanceLabel,
  wakeParamsHash,
  wakePresencePath,
  writeWakePresence,
} from "../../src/sources/index.js";
import { makeTempDir } from "../support/processes.js";

describe("wake source params normalization and identity", () => {
  it("sorts object keys recursively, keeps array order, normalizes -0 and separates {} from absent", () => {
    const first = normalizeWakeParams({ b: { y: 2, x: 1 }, a: [3, 1, 2], z: -0 });
    const second = normalizeWakeParams({ a: [3, 1, 2], z: 0, b: { x: 1, y: 2 } });
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(canonicalWakeParams(first.params)).toBe('{"a":[3,1,2],"b":{"x":1,"y":2},"z":0}');
    expect(first.params).toEqual(second.params);
    expect(wakeParamsHash(canonicalWakeParams({}))).not.toBe(
      wakeParamsHash(canonicalWakeParams({ a: 1 })),
    );
    expect(wakeInstanceKey("src")).toBe("src");
    expect(wakeInstanceKey("src", "{}")).not.toBe("src");
    expect(wakeInstanceKey("src", canonicalWakeParams({ b: 2, a: 1 }))).toBe(
      wakeInstanceKey("src", canonicalWakeParams({ a: 1, b: 2 })),
    );
    expect(wakeInstanceLabel("src")).toBe("src");
    expect(wakeInstanceLabel("src", '{"a":1}')).toBe('src {"a":1}');
  });

  it("refuses non-object top levels, non-JSON values, cycles and oversized params", () => {
    for (const value of [null, [], "text", 1, true]) {
      expect(normalizeWakeParams(value).ok).toBe(false);
    }
    for (const value of [
      { x: undefined },
      { x: Number.NaN },
      { x: Infinity },
      { x: 1n },
      { x: () => 1 },
      { x: Symbol("s") },
      { x: new Date() },
      { x: new Map() },
    ]) {
      const result = normalizeWakeParams(value);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toMatch(/params|JSON|plain/);
    }
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    const cycle = normalizeWakeParams(cyclic);
    expect(cycle.ok).toBe(false);
    if (!cycle.ok) expect(cycle.reason).toContain("circular");

    const big = "x".repeat(WAKE_SOURCE_PARAMS_MAX_BYTES);
    const tooBig = normalizeWakeParams({ big });
    expect(tooBig.ok).toBe(false);
    if (!tooBig.ok) expect(tooBig.reason).toContain("limit is 4096 bytes");
    const exact = normalizeWakeParams({ big: "x".repeat(WAKE_SOURCE_PARAMS_MAX_BYTES - 10) });
    expect(exact.ok).toBe(true);
  });

  it("deeply freezes params for ctx.params", () => {
    const frozen = freezeWakeParams({ b: { y: 2, x: 1 }, a: [1, 2] });
    expect(Object.isFrozen(frozen)).toBe(true);
    expect(Object.isFrozen(frozen.b)).toBe(true);
    expect(Object.isFrozen(frozen.a)).toBe(true);
    expect(canonicalWakeParams(frozen)).toBe('{"a":[1,2],"b":{"x":1,"y":2}}');
  });
});

describe("wake source params state and presence isolation", () => {
  it("keeps the no-params state path, adds a hash suffix per params instance, and shares key-order variants", async () => {
    const root = await makeTempDir();
    try {
      const scope = { cwd: "/work", sessionId: "s1" };
      const noParams = sourceStatePath(scope, "watcher");
      expect(noParams).not.toContain(wakeParamsHash("{}"));
      const canonA = canonicalWakeParams({ repo: "a", limit: 1 });
      const canonB = canonicalWakeParams({ repo: "b", limit: 1 });
      const a = wakeParamsHash(canonA);
      const empty = wakeParamsHash("{}");
      expect(sourceStatePath(scope, "watcher", canonA)).toContain(a);
      expect(sourceStatePath(scope, "watcher", canonA)).not.toBe(
        sourceStatePath(scope, "watcher", canonB),
      );
      expect(sourceStatePath(scope, "watcher", canonA)).not.toBe(sourceStatePath(scope, "watcher"));
      expect(sourceStatePath(scope, "watcher", empty)).not.toBe(noParams);
      expect(sourceStatePath({ cwd: "/work", sessionId: "s2" }, "watcher", canonA)).not.toBe(
        sourceStatePath(scope, "watcher", canonA),
      );

      const storeA = new SourceStateStore(sourceStatePath(scope, "watcher", canonA));
      await storeA.load();
      storeA.set({ cursor: 7 });
      await storeA.flush();
      const storeB = new SourceStateStore(sourceStatePath(scope, "watcher", canonB));
      await storeB.load();
      expect(storeB.get()).toBeUndefined();
      const noParamsStore = new SourceStateStore(sourceStatePath(scope, "watcher"));
      await noParamsStore.load();
      expect(noParamsStore.get()).toBeUndefined();
    } finally {
      await root.dispose();
    }
  });

  it("writes one presence file per instance, reads legacy no-params records, and removes only one instance", async () => {
    const root = await makeTempDir();
    try {
      const agentDir = join(root.path, "agent");
      const params = { repo: "a", limit: 1 };
      const canonical = canonicalWakeParams(params);
      await mkdir(join(agentDir, "pretty-task", "presence"), { recursive: true });
      await writeWakePresence(agentDir, { sessionId: "s1", pid: process.pid, sourceId: "src" });
      await writeWakePresence(agentDir, {
        sessionId: "s1",
        pid: process.pid,
        sourceId: "src",
        params: { limit: 1, repo: "a" },
      });
      await writeWakePresence(
        agentDir,
        { sessionId: "s2", pid: process.pid, sourceId: "src" },
        "{}",
      );
      expect(wakePresencePath(agentDir, "src", "s1")).not.toContain(wakeParamsHash(canonical));
      expect(wakePresencePath(agentDir, "src", "s1", canonical)).toContain(
        wakeParamsHash(canonical),
      );

      const records = await readWakePresence(agentDir);
      expect(records).toHaveLength(3);
      expect(records).toContainEqual({ sessionId: "s1", pid: process.pid, sourceId: "src" });
      expect(records).toContainEqual({
        sessionId: "s1",
        pid: process.pid,
        sourceId: "src",
        params: { limit: 1, repo: "a" },
      });
      expect(records).toContainEqual({ sessionId: "s2", pid: process.pid, sourceId: "src" });

      await removeWakePresence(agentDir, "src", "s1", canonical);
      const after = await readWakePresence(agentDir);
      expect(after).toHaveLength(2);
      expect(after.some((record) => record.params !== undefined)).toBe(false);
    } finally {
      await root.dispose();
    }
  });
});

async function makeScope() {
  const root = await makeTempDir();
  const agentDir = join(root.path, "agent");
  const projectDir = join(root.path, "project");
  await mkdir(userWakeSourcesDirectory(agentDir), { recursive: true });
  await mkdir(join(projectDir, ".pi"), { recursive: true });
  const markerKey = `__piPrettyTaskParamsTest_${String(Math.random()).slice(2)}`;
  (globalThis as Record<string, unknown>)[markerKey] = [];
  return {
    root,
    agentDir,
    projectDir,
    markerKey,
    events: () => (globalThis as Record<string, unknown>)[markerKey] as string[],
    dispose: async () => {
      delete (globalThis as Record<string, unknown>)[markerKey];
      await root.dispose();
    },
  };
}

const multiSourceText = (markerKey: string) => {
  const key = JSON.stringify(markerKey);
  return `export default (ctx) => {
  const label = ctx.params === undefined ? "none" : JSON.stringify(ctx.params);
  globalThis[${key}].push("factory:" + label + ":frozen=" + (ctx.params === undefined ? "na" : String(Object.isFrozen(ctx.params))));
  return {
    id: "multi",
    watch(emit) {
      globalThis[${key}].push("watch:" + label);
      const seen = ctx.state.get();
      ctx.state.set({ seen: (seen?.seen ?? 0) + 1, label });
      if (ctx.params?.tag === "a") emit({ key: "a-event" });
    },
    stop() {
      globalThis[${key}].push("stop:" + label);
    },
  };
};\n`;
};

describe("wake source params instances from a file factory", () => {
  it("spawns one factory per params value, passes canonical frozen ctx.params, and isolates state and watches", async () => {
    const scope = await makeScope();
    try {
      await writeFile(
        join(userWakeSourcesDirectory(scope.agentDir), "multi.ts"),
        multiSourceText(scope.markerKey),
      );
      const snapshot = await loadWakeSources({
        agentDir: scope.agentDir,
        projectDir: scope.projectDir,
        sessionId: "s1",
      });
      expect(snapshot.loaded.map((source) => source.id)).toEqual(["multi"]);
      const base = snapshot.loaded[0];
      if (base === undefined) throw new Error("missing base source");
      expect(base.params).toBeUndefined();
      expect(base.canonicalParams).toBeUndefined();

      const instanceA = await base.spawnInstance({ tag: "a", n: 1 });
      const instanceA2 = await base.spawnInstance({ n: 1, tag: "a" });
      const instanceB = await base.spawnInstance({ tag: "b" });
      const instanceEmpty = await base.spawnInstance({});
      expect(instanceA.params).toEqual({ n: 1, tag: "a" });
      expect(instanceA.canonicalParams).toBe('{"n":1,"tag":"a"}');
      expect(instanceA2.canonicalParams).toBe(instanceA.canonicalParams);
      expect(Object.isFrozen(instanceA.params)).toBe(true);
      expect(instanceB.canonicalParams).not.toBe(instanceA.canonicalParams);
      expect(instanceEmpty.canonicalParams).toBe("{}");
      expect(
        scope.events().filter((line) => line === 'factory:{"n":1,"tag":"a"}:frozen=true'),
      ).toHaveLength(2);
      expect(scope.events()).toContain('factory:{"n":1,"tag":"a"}:frozen=true');

      const baseEvents: string[] = [];
      const aEvents: string[] = [];
      const bEvents: string[] = [];
      base.start((event) => baseEvents.push(event.key));
      instanceA.start((event) => aEvents.push(event.key));
      instanceB.start((event) => bEvents.push(event.key));
      expect(baseEvents).toEqual([]);
      expect(aEvents).toEqual(["a-event"]);
      expect(bEvents).toEqual([]);
      expect(scope.events()).toContain("watch:none");
      expect(scope.events()).toContain('watch:{"n":1,"tag":"a"}');
      expect(scope.events()).toContain('watch:{"tag":"b"}');
      await instanceA.stop();
      await instanceA2.stop();
      await instanceB.stop();
      await instanceEmpty.stop();
      await base.stop();
      expect(scope.events()).toContain('stop:{"n":1,"tag":"a"}');
      expect(scope.events().filter((line) => line === 'stop:{"n":1,"tag":"a"}')).toHaveLength(2);

      const scopeKey = { cwd: scope.projectDir, sessionId: "s1" };
      const stateA = new SourceStateStore(
        sourceStatePath(scopeKey, "multi", instanceA.canonicalParams),
      );
      const stateA2 = new SourceStateStore(
        sourceStatePath(scopeKey, "multi", instanceA2.canonicalParams),
      );
      const stateB = new SourceStateStore(
        sourceStatePath(scopeKey, "multi", instanceB.canonicalParams),
      );
      const stateNone = new SourceStateStore(sourceStatePath(scopeKey, "multi"));
      const stateEmpty = new SourceStateStore(sourceStatePath(scopeKey, "multi", "{}"));
      await Promise.all([
        stateA.load(),
        stateA2.load(),
        stateB.load(),
        stateNone.load(),
        stateEmpty.load(),
      ]);
      expect(stateA.get()).toEqual({ label: '{"n":1,"tag":"a"}', seen: 1 });
      expect(stateA2.get()).toEqual({ label: '{"n":1,"tag":"a"}', seen: 1 });
      expect(stateB.get()).toEqual({ label: '{"tag":"b"}', seen: 1 });
      expect(stateNone.get()).toEqual({ label: "none", seen: 1 });
      expect(stateEmpty.get()).toBeUndefined();
    } finally {
      await scope.dispose();
    }
  });

  it("refuses invalid params, built-ins, and broken factories without leaking a handle", async () => {
    const scope = await makeScope();
    try {
      await writeFile(
        join(userWakeSourcesDirectory(scope.agentDir), "multi.ts"),
        multiSourceText(scope.markerKey),
      );
      await writeFile(
        join(userWakeSourcesDirectory(scope.agentDir), "broken.ts"),
        `export default (ctx) => ({ id: ctx.params?.bad ? "wrong-id" : "broken", watch() {}, stop() {} });\n`,
      );
      const snapshot = await loadWakeSources({
        agentDir: scope.agentDir,
        projectDir: scope.projectDir,
        sessionId: "s1",
      });
      const multi = snapshot.loaded.find((source) => source.id === "multi");
      const broken = snapshot.loaded.find((source) => source.id === "broken");
      if (multi === undefined || broken === undefined) throw new Error("missing fixtures");

      await expect(multi.spawnInstance({ x: undefined })).rejects.toThrow(/Invalid params/);
      await expect(broken.spawnInstance({ bad: true })).rejects.toThrow(/returned id "wrong-id"/);

      const builtin: LoadedWakeSource = new LoadedWakeSource({
        source: { id: "builtin", watch() {}, stop() {} } satisfies WakeSource,
        layer: "builtin",
        context: {} as never,
        now: () => 0,
        log: () => undefined,
      });
      await expect(builtin.spawnInstance({ a: 1 })).rejects.toThrow(
        /built-in source does not support params/,
      );
    } finally {
      await scope.dispose();
    }
  });
});
