/**
 * Wake-source loading, trust gating, context/poll and state behaviour.
 * Uses real `.mjs` fixtures written into a temporary project and agent dir.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  loadWakeSources,
  projectWakeSourcesDirectory,
  SourceStateStore,
  sourceStatePath,
  trustSourceFile,
  userWakeSourcesDirectory,
  type WakeSource,
  type WakeSourceTimers,
  wakeSourceTrustFile,
} from "../../src/sources/index.js";
import { makeTempDir } from "../support/processes.js";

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
  fireFirst(): number {
    const entry = this.scheduled.shift();
    if (entry === undefined) throw new Error("no timer scheduled");
    entry.callback();
    return entry.ms;
  }
  delays(): number[] {
    return this.scheduled.map((entry) => entry.ms);
  }
}

async function makeScope() {
  const root = await makeTempDir();
  const agentDir = join(root.path, "agent");
  const projectDir = join(root.path, "project");
  await mkdir(userWakeSourcesDirectory(agentDir), { recursive: true });
  await mkdir(projectWakeSourcesDirectory(projectDir), { recursive: true });
  return { root, agentDir, projectDir };
}

function userSource(id: string, answer = "ok"): string {
  return `export default (ctx) => ({
    id: ${JSON.stringify(id)},
    describe: "test source",
    watch(emit) {
      emit({ key: ${JSON.stringify(answer)} });
    },
    stop() {},
  });\n`;
}

const userFile = (agentDir: string, name: string) => join(userWakeSourcesDirectory(agentDir), name);
const projectFile = (projectDir: string, name: string) =>
  join(projectWakeSourcesDirectory(projectDir), name);

describe("wake source loader", () => {
  it("auto-loads user sources, keeps project sources pending until trusted, and re-checks hash", async () => {
    const scope = await makeScope();
    try {
      await writeFile(userFile(scope.agentDir, "user-ok.mjs"), userSource("u1"));
      await writeFile(userFile(scope.agentDir, "ignore.txt"), "ignored");
      await mkdir(join(userWakeSourcesDirectory(scope.agentDir), "nested"), { recursive: true });
      await writeFile(
        join(userWakeSourcesDirectory(scope.agentDir), "nested", "deep.mjs"),
        userSource("deep"),
      );
      const projectPath = projectFile(scope.projectDir, "proj.mjs");
      await writeFile(projectPath, userSource("p1"));
      const imported: string[] = [];
      const importModule = async (url: string) => {
        imported.push(url);
        return import(url);
      };

      const first = await loadWakeSources({
        agentDir: scope.agentDir,
        projectDir: scope.projectDir,
        sessionId: "s1",
        importModule,
      });
      expect(first.loaded.map((source) => source.id)).toEqual(["u1"]);
      expect(first.pending).toHaveLength(1);
      expect(first.pending[0]?.code).toBe("trust-required");
      expect(first.skipped).toEqual([]);
      // Untrusted project source must not be imported.
      expect(imported.some((url) => url.includes("proj.mjs"))).toBe(false);
      await Promise.all(first.loaded.map((source) => source.stop()));

      const trustFile = wakeSourceTrustFile(scope.agentDir);
      await trustSourceFile(trustFile, projectPath);
      const second = await loadWakeSources({
        agentDir: scope.agentDir,
        projectDir: scope.projectDir,
        sessionId: "s1",
        importModule,
      });
      expect(second.loaded.map((source) => source.id)).toEqual(["u1", "p1"]);
      expect(second.pending).toEqual([]);
      await Promise.all(second.loaded.map((source) => source.stop()));

      await writeFile(projectPath, userSource("p1", "changed"));
      const third = await loadWakeSources({
        agentDir: scope.agentDir,
        projectDir: scope.projectDir,
        sessionId: "s1",
        importModule,
      });
      expect(third.loaded.map((source) => source.id)).toEqual(["u1"]);
      expect(third.pending[0]?.code).toBe("trust-changed");
      await Promise.all(third.loaded.map((source) => source.stop()));
    } finally {
      await scope.root.dispose();
    }
  });

  it("skips only the bad source with a reason and keeps the valid ones", async () => {
    const scope = await makeScope();
    try {
      await writeFile(userFile(scope.agentDir, "syntax.mjs"), "export default (ctx) => {\n");
      await writeFile(userFile(scope.agentDir, "nodefault.mjs"), "export const id = 'x';\n");
      await writeFile(
        userFile(scope.agentDir, "imports.mjs"),
        `import { readFileSync } from "node:fs";\nexport default () => ({ id: "bad", watch() {}, stop() {} });\n`,
      );
      await writeFile(
        userFile(scope.agentDir, "factory-throws.mjs"),
        `export default () => { throw new Error("boom"); };\n`,
      );
      await writeFile(
        userFile(scope.agentDir, "factory-io.mjs"),
        `export default (ctx) => { ctx.log("too early"); return { id: "io", watch() {}, stop() {} }; };\n`,
      );
      await writeFile(userFile(scope.agentDir, "valid.mjs"), userSource("valid"));

      const snapshot = await loadWakeSources({
        agentDir: scope.agentDir,
        projectDir: scope.projectDir,
        sessionId: "s1",
      });
      expect(snapshot.loaded.map((source) => source.id)).toEqual(["valid"]);
      const codes = snapshot.skipped.map(
        (entry) => `${entry.file?.split(/[\\/]/).pop()}:${entry.code}`,
      );
      expect(codes).toEqual([
        "factory-io.mjs:factory-failed",
        "factory-throws.mjs:factory-failed",
        "imports.mjs:not-zero-import",
        "nodefault.mjs:invalid-shape",
        "syntax.mjs:import-failed",
      ]);
      for (const entry of snapshot.skipped) expect(entry.reason).toBeTruthy();
      expect(snapshot.notices).toHaveLength(5);
      await Promise.all(snapshot.loaded.map((source) => source.stop()));
    } finally {
      await scope.root.dispose();
    }
  });

  it("resolves id conflicts by builtin > user > project and notifies", async () => {
    const scope = await makeScope();
    try {
      await writeFile(userFile(scope.agentDir, "user.mjs"), userSource("same", "user"));
      const projectPath = projectFile(scope.projectDir, "proj.mjs");
      await writeFile(projectPath, userSource("same", "project"));
      await trustSourceFile(wakeSourceTrustFile(scope.agentDir), projectPath);
      const builtinSource: WakeSource = {
        id: "same",
        describe: "builtin",
        watch() {},
        stop() {},
      };
      const notices: string[] = [];

      const withBuiltin = await loadWakeSources({
        agentDir: scope.agentDir,
        projectDir: scope.projectDir,
        sessionId: "s1",
        builtins: [{ source: builtinSource, dir: scope.projectDir }],
        notify: (message) => notices.push(message),
      });
      expect(withBuiltin.loaded.map((source) => `${source.id}:${source.layer}`)).toEqual([
        "same:builtin",
      ]);
      expect(withBuiltin.skipped.map((entry) => entry.code)).toEqual([
        "duplicate-id",
        "duplicate-id",
      ]);
      expect(notices.length).toBe(2);
      await Promise.all(withBuiltin.loaded.map((source) => source.stop()));

      const noBuiltin = await loadWakeSources({
        agentDir: scope.agentDir,
        projectDir: scope.projectDir,
        sessionId: "s1",
      });
      expect(noBuiltin.loaded.map((source) => `${source.id}:${source.layer}`)).toEqual([
        "same:user",
      ]);
      expect(noBuiltin.skipped.map((entry) => entry.code)).toEqual(["duplicate-id"]);
      await Promise.all(noBuiltin.loaded.map((source) => source.stop()));
    } finally {
      await scope.root.dispose();
    }
  });
});

describe("wake source context and poll", () => {
  it("runs a source: watch emits clean keys, poll skips overlap, backs off, and stops timers", async () => {
    const scope = await makeScope();
    try {
      await writeFile(
        userFile(scope.agentDir, "watcher.mjs"),
        `export default (ctx) => ({
          id: "watcher",
          watch(emit) {
            emit({ key: "bad\\nkey\\u0007" });
            ctx.poll(100, async () => {
              emit({ key: "tick" });
            });
          },
          stop() {},
        });\n`,
      );
      const timers = new ManualTimers();
      const snapshot = await loadWakeSources({
        agentDir: scope.agentDir,
        projectDir: scope.projectDir,
        sessionId: "s1",
        timers,
      });
      const handle = snapshot.loaded[0];
      expect(handle).toBeDefined();
      const events: string[] = [];
      handle?.start((event) => events.push(event.key));
      expect(events).toEqual(["badkey"]);
      expect(timers.delays()).toEqual([100]);

      // First tick starts (not yet resolved), next slot is scheduled.
      timers.fireFirst();
      expect(timers.delays()).toEqual([100]);
      // Second slot arrives while the first tick is still running: skipped.
      timers.fireFirst();
      expect(events).toEqual(["badkey", "tick"]);
      expect(timers.delays()).toEqual([100]);

      await handle?.stop();
      expect(timers.scheduled).toEqual([]);
      expect(handle?.stop()).toBe(handle?.stop());
    } finally {
      await scope.root.dispose();
    }
  });

  it("backs off on tick failure and resets after a success", async () => {
    const scope = await makeScope();
    try {
      const { WakeSourceContextController } = await import("../../src/sources/context.js");
      const timers = new ManualTimers();
      const logs: string[] = [];
      const controller = new WakeSourceContextController({
        dir: scope.projectDir,
        timers,
        log: (message) => logs.push(message),
      });
      controller.bind(
        new SourceStateStore(sourceStatePath({ cwd: scope.projectDir, sessionId: "s" }, "id")),
      );
      let calls = 0;
      let fail = true;
      controller.ctx.poll(100, () => {
        calls += 1;
        if (fail) throw new Error("tick exploded");
      });
      expect(timers.delays()).toEqual([100]);
      timers.fireFirst();
      expect(timers.delays()).toEqual([200]);
      timers.fireFirst();
      expect(timers.delays()).toEqual([400]);
      expect(calls).toBe(2);
      expect(logs.some((line) => line.includes("tick exploded"))).toBe(true);
      fail = false;
      timers.fireFirst();
      expect(timers.delays()).toEqual([100]);
      controller.dispose();
      expect(timers.scheduled).toEqual([]);
    } finally {
      await scope.root.dispose();
    }
  });

  it("refuses ctx I/O during the factory phase", async () => {
    const { WakeSourceContextController } = await import("../../src/sources/context.js");
    const controller = new WakeSourceContextController({ dir: "/tmp" });
    expect(() => controller.ctx.log("x")).toThrow(/not allowed while the source factory runs/);
    expect(() => controller.ctx.notify("x")).toThrow(/not allowed/);
    expect(() => controller.ctx.poll(10, () => undefined)).toThrow(/not allowed/);
    expect(() => controller.ctx.state.get()).toThrow(/not allowed/);
    expect(controller.ctx.now()).toEqual(expect.any(Number));
    controller.dispose();
  });
});

describe("wake source state", () => {
  it("persists state per (session, source) across loads and cold-starts empty", async () => {
    const scope = await makeScope();
    try {
      const scopeKey = { cwd: scope.projectDir, sessionId: "s1" };
      const store = new SourceStateStore(sourceStatePath(scopeKey, "watcher"));
      await store.load();
      expect(store.get()).toBeUndefined();
      store.set({ cursor: 42 });
      await store.flush();

      const reloaded = new SourceStateStore(sourceStatePath(scopeKey, "watcher"));
      await reloaded.load();
      expect(reloaded.get()).toEqual({ cursor: 42 });

      const otherSession = new SourceStateStore(
        sourceStatePath({ cwd: scope.projectDir, sessionId: "s2" }, "watcher"),
      );
      await otherSession.load();
      expect(otherSession.get()).toBeUndefined();

      const otherSource = new SourceStateStore(sourceStatePath(scopeKey, "other"));
      await otherSource.load();
      expect(otherSource.get()).toBeUndefined();
    } finally {
      await scope.root.dispose();
    }
  });

  it("surfaces ctx.state from the loader and writes it to disk", async () => {
    const scope = await makeScope();
    try {
      await writeFile(
        userFile(scope.agentDir, "stateful.mjs"),
        `export default (ctx) => ({
          id: "stateful",
          watch(emit) {
            const before = ctx.state.get();
            ctx.state.set({ seen: (before?.seen ?? 0) + 1 });
            emit({ key: "saved" });
          },
          stop() {},
        });\n`,
      );
      const first = await loadWakeSources({
        agentDir: scope.agentDir,
        projectDir: scope.projectDir,
        sessionId: "s1",
      });
      const events: string[] = [];
      first.loaded[0]?.start((event) => events.push(event.key));
      await first.loaded[0]?.stop();
      expect(events).toEqual(["saved"]);

      const second = await loadWakeSources({
        agentDir: scope.agentDir,
        projectDir: scope.projectDir,
        sessionId: "s1",
      });
      second.loaded[0]?.start((event) => events.push(event.key));
      await second.loaded[0]?.stop();
      const store = new SourceStateStore(
        sourceStatePath({ cwd: scope.projectDir, sessionId: "s1" }, "stateful"),
      );
      await store.load();
      expect(store.get()).toEqual({ seen: 2 });
    } finally {
      await scope.root.dispose();
    }
  });
});
