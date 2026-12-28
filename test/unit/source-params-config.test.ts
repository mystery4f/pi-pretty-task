/**
 * Source-level params config (ADR-0065): path derivation, validation, shallow
 * merge, loader config checks, trust ordering and unchanged-handle reuse.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  canonicalWakeParams,
  effectiveWakeParams,
  loadWakeSources,
  parseWakeParamsConfig,
  projectWakeSourcesDirectory,
  readWakeParamsConfig,
  readWakePresence,
  runWakeSourceTrial,
  trustSourceFile,
  userWakeSourcesDirectory,
  wakeParamsConfigPath,
  wakeSourceTrustFile,
} from "../../src/sources/index.js";
import { makeTempDir } from "../support/processes.js";

const cleanup: Array<() => Promise<void>> = [];
const markers: string[] = [];

afterEach(async () => {
  for (const key of markers.splice(0)) delete (globalThis as Record<string, unknown>)[key];
  while (cleanup.length > 0) await cleanup.pop()?.();
});

interface Registry {
  calls: string[];
  watches: string[];
  stops: string[];
  frozen: boolean;
  emitted: Record<string, (event: { key: string }) => void>;
}

function paramsSource(markerKey: string, id: string): string {
  const key = JSON.stringify(markerKey);
  return `const reg = globalThis[${key}];
export default (ctx) => {
  const label = ctx.params === undefined ? "none" : JSON.stringify(ctx.params);
  reg.calls.push(label);
  const frozen = (value) => value === null || typeof value !== "object" || (Object.isFrozen(value) && Object.values(value).every(frozen));
  if (!frozen(ctx.params)) reg.frozen = false;
  return {
    id: ${JSON.stringify(id)},
    watch(emit) {
      reg.watches.push(label);
      reg.emitted[label] = emit;
      emit({ key: label });
      const seen = ctx.state.get();
      ctx.state.set({ seen: (seen?.seen ?? 0) + 1, label });
    },
    stop() {
      reg.stops.push(label);
    },
  };
};
`;
}

async function setup() {
  const root = await makeTempDir();
  cleanup.push(() => root.dispose());
  const agentDir = join(root.path, "agent");
  const projectDir = join(root.path, "project");
  await mkdir(userWakeSourcesDirectory(agentDir), { recursive: true });
  await mkdir(projectWakeSourcesDirectory(projectDir), { recursive: true });
  const markerKey = `__piPrettyTaskSourceParams_${String(Math.random()).slice(2)}`;
  const registry: Registry = { calls: [], watches: [], stops: [], frozen: true, emitted: {} };
  (globalThis as Record<string, unknown>)[markerKey] = registry;
  markers.push(markerKey);
  const userFile = (name: string) => join(userWakeSourcesDirectory(agentDir), name);
  const projectFile = (name: string) => join(projectWakeSourcesDirectory(projectDir), name);
  return { root, agentDir, projectDir, markerKey, registry, userFile, projectFile };
}

describe("source params config helpers", () => {
  it("derives paths, parses valid shapes and refuses invalid or oversized ones", () => {
    expect(wakeParamsConfigPath("/sources/foo.bar.ts")).toBe("/sources/foo.bar.params.json");
    expect(wakeParamsConfigPath("/sources/foo.json")).toBeUndefined();

    const parsed = parseWakeParamsConfig(
      '\uFEFF{"b":2,"a":{"z":1,"y":2}}',
      "/sources/foo.params.json",
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok || parsed.config === undefined) throw new Error("expected config");
    expect(parsed.config.file).toBe("/sources/foo.params.json");
    expect(parsed.config.canonicalParams).toBe('{"a":{"y":2,"z":1},"b":2}');
    expect(JSON.stringify(parsed.config.params)).toBe('{"a":{"y":2,"z":1},"b":2}');
    expect(Object.isFrozen(parsed.config.params)).toBe(true);
    expect(Object.isFrozen(parsed.config.params.a)).toBe(true);

    const empty = parseWakeParamsConfig("{}", "/sources/empty.params.json");
    expect(empty.ok).toBe(true);
    if (!empty.ok || empty.config === undefined) throw new Error("expected empty config");
    expect(empty.config.canonicalParams).toBe("{}");
    expect(empty.config.params).toEqual({});

    for (const text of ["not json", "null", "[]", "42", '"x"']) {
      const result = parseWakeParamsConfig(text, "/sources/bad.params.json");
      expect(result.ok).toBe(false);
      if (result.ok) throw new Error("expected failure");
      expect(result.reason).toContain("/sources/bad.params.json");
    }
    const oversized = parseWakeParamsConfig(
      JSON.stringify({ a: "x".repeat(4097) }),
      "/sources/big.params.json",
    );
    expect(oversized.ok).toBe(false);
    if (oversized.ok) throw new Error("expected failure");
    expect(oversized.reason).toContain("/sources/big.params.json");
    expect(oversized.reason).toContain("4096");
  });

  it("shallow-merges fixed config params with loop params and distinguishes explicit empty params", async () => {
    const noParams = effectiveWakeParams(undefined, undefined);
    expect(noParams).toEqual({ ok: true });
    expect(
      "params" in noParams && "canonicalParams" in noParams ? "params" in noParams : false,
    ).toBe(false);

    const explicitEmpty = effectiveWakeParams(undefined, {});
    expect(explicitEmpty).toMatchObject({ ok: true, params: {}, canonicalParams: "{}" });

    const fixedEmpty = effectiveWakeParams({}, undefined);
    expect(fixedEmpty).toMatchObject({ ok: true, params: {}, canonicalParams: "{}" });

    const merged = effectiveWakeParams(
      { a: { x: 1 }, b: [1], c: 1 },
      { a: { y: 2 }, b: [2], d: 3 },
    );
    expect(merged.ok).toBe(true);
    if (!merged.ok) throw new Error("expected merge");
    expect(merged.params).toEqual({ a: { y: 2 }, b: [2], c: 1, d: 3 });
    expect(merged.canonicalParams).toBe(canonicalWakeParams(merged.params ?? {}));
    expect(Object.isFrozen(merged.params)).toBe(true);
    expect(Object.isFrozen(merged.params?.a)).toBe(true);
    expect(Object.isFrozen(merged.params?.b)).toBe(true);

    const replaced = effectiveWakeParams({ a: { x: 1 }, b: 1 }, { a: null, b: 2 });
    expect(replaced).toMatchObject({ ok: true, params: { a: null, b: 2 } });

    const oversized = effectiveWakeParams({ a: "x".repeat(4090) }, { b: "y".repeat(20) });
    expect(oversized.ok).toBe(false);
    if (oversized.ok) throw new Error("expected failure");
    expect(oversized.reason).toContain("4096");

    const badFixed = effectiveWakeParams(
      { a: undefined } as unknown as Record<string, unknown>,
      {},
    );
    expect(badFixed.ok).toBe(false);
  });

  it("reads a missing config as absent and reports the config path on read errors", async () => {
    const scope = await setup();
    const source = scope.userFile("missing.ts");
    const absent = await readWakeParamsConfig(source, async () => {
      const error = new Error("missing") as NodeJS.ErrnoException;
      error.code = "ENOENT";
      throw error;
    });
    expect(absent).toEqual({ ok: true });

    const failed = await readWakeParamsConfig(source, async () => {
      throw new Error("permission denied");
    });
    expect(failed.ok).toBe(false);
    if (failed.ok) throw new Error("expected failure");
    expect(failed.reason).toContain(scope.userFile("missing.params.json"));
    expect(failed.reason).toContain("permission denied");
  });
});

describe("wake source params config loading", () => {
  it("loads fixed params, skips invalid configs without importing them, ignores unrelated json and checks project trust first", async () => {
    const scope = await setup();
    await writeFile(scope.userFile("cfg.ts"), paramsSource(scope.markerKey, "cfg"));
    await writeFile(scope.userFile("cfg.params.json"), '\uFEFF{"tag":"base","nested":{"a":1}}');
    await writeFile(scope.userFile("other.json"), "{not json");
    await writeFile(scope.userFile("orphan.params.json"), "{not json");
    await writeFile(scope.userFile("broken.ts"), paramsSource(scope.markerKey, "broken"));
    await writeFile(scope.userFile("broken.params.json"), "[]");
    await writeFile(scope.userFile("badread.ts"), paramsSource(scope.markerKey, "badread"));
    await writeFile(scope.userFile("badread.params.json"), '{"ok":true}');
    await writeFile(scope.projectFile("proj.ts"), paramsSource(scope.markerKey, "proj"));
    await writeFile(scope.projectFile("proj.params.json"), "[]");

    const imported: string[] = [];
    const configReads: string[] = [];
    const snapshot = await loadWakeSources({
      agentDir: scope.agentDir,
      projectDir: scope.projectDir,
      sessionId: "s1",
      importModule: async (url) => {
        imported.push(url);
        return import(url);
      },
      readTextFile: async (file) => {
        if (file.endsWith(".params.json")) configReads.push(file);
        if (file.endsWith("badread.params.json")) throw new Error("boom read");
        return await (await import("node:fs/promises")).readFile(file, "utf8");
      },
    });

    expect(snapshot.loaded.map((handle) => handle.id)).toEqual(["cfg"]);
    const cfg = snapshot.loaded[0];
    if (cfg === undefined) throw new Error("missing cfg");
    expect(cfg.params).toEqual({ nested: { a: 1 }, tag: "base" });
    expect(cfg.canonicalParams).toBe(canonicalWakeParams({ tag: "base", nested: { a: 1 } }));
    expect(Object.isFrozen(cfg.params)).toBe(true);
    expect(scope.registry.frozen).toBe(true);
    expect(scope.registry.calls).toEqual(['{"nested":{"a":1},"tag":"base"}']);

    const skipped = snapshot.skipped.map((entry) => ({
      code: entry.code,
      file: entry.file,
      reason: entry.reason,
    }));
    expect(skipped.map((entry) => entry.file?.split(/[\\/]/).pop()).sort()).toEqual([
      "badread.ts",
      "broken.ts",
    ]);
    for (const entry of skipped) {
      expect(entry.code).toBe("invalid-config");
      expect(entry.reason).toContain(".params.json");
    }
    expect(skipped.find((entry) => entry.file?.endsWith("badread.ts"))?.reason).toContain(
      "boom read",
    );
    expect(snapshot.pending.map((entry) => entry.file?.split(/[\\/]/).pop())).toEqual(["proj.ts"]);
    expect(snapshot.pending[0]?.code).toBe("trust-required");
    expect(imported.some((url) => url.includes("broken.ts") || url.includes("badread.ts"))).toBe(
      false,
    );
    expect(scope.registry.calls).toHaveLength(1);
    expect(configReads.some((file) => file.endsWith("proj.params.json"))).toBe(false);
    expect(
      configReads.some(
        (file) => file.endsWith("other.json") || file.endsWith("orphan.params.json"),
      ),
    ).toBe(false);
    expect(snapshot.entries.some((entry) => entry.file?.endsWith("orphan.params.json"))).toBe(
      false,
    );

    await Promise.all(snapshot.loaded.map((handle) => handle.stop()));
  });

  it("keeps project trust tied to the source hash across config edits and requires re-trust after source edits", async () => {
    const scope = await setup();
    const projectPath = scope.projectFile("proj.ts");
    await writeFile(projectPath, paramsSource(scope.markerKey, "proj"));
    await writeFile(scope.projectFile("proj.params.json"), '{"tag":"one"}');
    await trustSourceFile(wakeSourceTrustFile(scope.agentDir), projectPath);

    const first = await loadWakeSources({
      agentDir: scope.agentDir,
      projectDir: scope.projectDir,
      sessionId: "s1",
    });
    expect(first.loaded.map((handle) => handle.id)).toEqual(["proj"]);
    expect(first.loaded[0]?.params).toEqual({ tag: "one" });
    await Promise.all(first.loaded.map((handle) => handle.stop()));

    await writeFile(scope.projectFile("proj.params.json"), '{"tag":"two"}');
    const configChanged = await loadWakeSources({
      agentDir: scope.agentDir,
      projectDir: scope.projectDir,
      sessionId: "s1",
      reuse: first.loaded,
    });
    expect(configChanged.pending).toEqual([]);
    expect(configChanged.loaded[0]?.params).toEqual({ tag: "two" });
    expect(configChanged.loaded[0]).not.toBe(first.loaded[0]);
    await Promise.all(configChanged.loaded.map((handle) => handle.stop()));

    await writeFile(projectPath, `${paramsSource(scope.markerKey, "proj")}\n// changed source\n`);
    const sourceChanged = await loadWakeSources({
      agentDir: scope.agentDir,
      projectDir: scope.projectDir,
      sessionId: "s1",
      reuse: configChanged.loaded,
    });
    expect(sourceChanged.loaded).toEqual([]);
    expect(sourceChanged.pending[0]?.code).toBe("trust-changed");
  });

  it("reuses an unchanged handle without importing or calling the factory and rebuilds on config or source changes", async () => {
    const scope = await setup();
    const sourcePath = scope.userFile("reuse.ts");
    await writeFile(sourcePath, paramsSource(scope.markerKey, "reuse"));
    await writeFile(scope.userFile("reuse.params.json"), '{"tag":"a"}');
    let imports = 0;
    const importModule = async (url: string) => {
      imports += 1;
      return import(url);
    };
    const first = await loadWakeSources({
      agentDir: scope.agentDir,
      projectDir: scope.projectDir,
      sessionId: "s1",
      importModule,
    });
    expect(imports).toBe(1);
    expect(scope.registry.calls).toEqual(['{"tag":"a"}']);
    const oldHandle = first.loaded[0];
    if (oldHandle === undefined) throw new Error("missing handle");

    const unchanged = await loadWakeSources({
      agentDir: scope.agentDir,
      projectDir: scope.projectDir,
      sessionId: "s1",
      importModule,
      reuse: first.loaded,
    });
    expect(unchanged.loaded[0]).toBe(oldHandle);
    expect(imports).toBe(1);
    expect(scope.registry.calls).toEqual(['{"tag":"a"}']);
    expect(scope.registry.stops).toEqual([]);

    await writeFile(scope.userFile("reuse.params.json"), '{"tag":"b"}');
    const configChanged = await loadWakeSources({
      agentDir: scope.agentDir,
      projectDir: scope.projectDir,
      sessionId: "s1",
      importModule,
      reuse: unchanged.loaded,
    });
    expect(configChanged.loaded[0]).not.toBe(oldHandle);
    expect(imports).toBe(2);
    expect(scope.registry.calls).toEqual(['{"tag":"a"}', '{"tag":"b"}']);
    await Promise.all(unchanged.loaded.map((handle) => handle.stop()));

    await writeFile(scope.userFile("reuse.params.json"), "[]");
    const invalid = await loadWakeSources({
      agentDir: scope.agentDir,
      projectDir: scope.projectDir,
      sessionId: "s1",
      importModule,
      reuse: configChanged.loaded,
    });
    expect(invalid.loaded).toEqual([]);
    expect(invalid.skipped[0]?.code).toBe("invalid-config");
    expect(imports).toBe(2);
    await Promise.all(configChanged.loaded.map((handle) => handle.stop()));
  });

  it("returns to the bare no-config identity after the config file is removed and keeps explicit {} distinct", async () => {
    const scope = await setup();
    await writeFile(scope.userFile("empty.ts"), paramsSource(scope.markerKey, "empty"));
    await writeFile(scope.userFile("empty.params.json"), "{}");
    const empty = await loadWakeSources({
      agentDir: scope.agentDir,
      projectDir: scope.projectDir,
      sessionId: "s1",
    });
    expect(empty.loaded[0]?.params).toEqual({});
    expect(empty.loaded[0]?.canonicalParams).toBe("{}");
    expect(scope.registry.calls).toEqual(["{}"]);

    await rm(scope.userFile("empty.params.json"));
    const bare = await loadWakeSources({
      agentDir: scope.agentDir,
      projectDir: scope.projectDir,
      sessionId: "s1",
      reuse: empty.loaded,
    });
    expect(bare.loaded[0]?.params).toBeUndefined();
    expect(bare.loaded[0]?.canonicalParams).toBeUndefined();
    expect(scope.registry.calls).toEqual(["{}", "none"]);
    await Promise.all([...empty.loaded, ...bare.loaded].map((handle) => handle.stop()));
  });
});

describe("source params config trial path", () => {
  it("applies fixed params during a trial without writing real state or presence and refuses invalid configs", async () => {
    const scope = await setup();
    const sourcePath = scope.userFile("trial.ts");
    await writeFile(sourcePath, paramsSource(scope.markerKey, "trial"));
    await writeFile(scope.userFile("trial.params.json"), '{"tag":"trial"}');
    const result = await runWakeSourceTrial({
      layer: "user",
      id: "trial",
      file: sourcePath,
      agentDir: scope.agentDir,
      durationMs: 15,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected trial success");
    expect(result.events.map((event) => event.key)).toEqual(['{"tag":"trial"}']);
    expect(scope.registry.calls).toEqual(['{"tag":"trial"}']);
    expect(scope.registry.frozen).toBe(true);
    expect(await readWakePresence(scope.agentDir)).toEqual([]);

    await writeFile(scope.userFile("trial.params.json"), "[]");
    const invalid = await runWakeSourceTrial({
      layer: "user",
      id: "trial",
      file: sourcePath,
      agentDir: scope.agentDir,
      durationMs: 15,
    });
    expect(invalid.ok).toBe(false);
    if (invalid.ok) throw new Error("expected trial failure");
    expect(invalid.code).toBe("invalid-config");
    expect(invalid.reason).toContain("trial.params.json");
    expect(scope.registry.calls).toHaveLength(1);

    const projectPath = scope.projectFile("proj.ts");
    await writeFile(projectPath, paramsSource(scope.markerKey, "proj"));
    await writeFile(scope.projectFile("proj.params.json"), "[]");
    const untrusted = await runWakeSourceTrial({
      layer: "project",
      id: "proj",
      file: projectPath,
      agentDir: scope.agentDir,
      durationMs: 15,
    });
    expect(untrusted.ok).toBe(false);
    if (untrusted.ok) throw new Error("expected trust failure");
    expect(untrusted.code).toBe("trust-required");
    expect(scope.registry.calls).toHaveLength(1);
  });
});
