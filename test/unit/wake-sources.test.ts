/**
 * Wake-source loading, trust gating, context/poll and state behaviour.
 * Uses real `.ts` fixtures written into a temporary project and agent dir.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  ensureWakeSourceWorkspace,
  LoadedWakeSource,
  loadWakeSources,
  projectWakeSourcesDirectory,
  SourceStateStore,
  sourceStatePath,
  trustSourceFile,
  userWakeSourcesDirectory,
  WAKE_SOURCE_TSCONFIG_MARKER,
  type WakeSource,
  type WakeSourceContextController,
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
      await writeFile(userFile(scope.agentDir, "user-ok.ts"), userSource("u1"));
      await writeFile(userFile(scope.agentDir, "ignore.txt"), "ignored");
      await mkdir(join(userWakeSourcesDirectory(scope.agentDir), "nested"), { recursive: true });
      await writeFile(
        join(userWakeSourcesDirectory(scope.agentDir), "nested", "deep.ts"),
        userSource("deep"),
      );
      const projectPath = projectFile(scope.projectDir, "proj.ts");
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
      expect(imported.some((url) => url.includes("proj.ts"))).toBe(false);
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
      await writeFile(userFile(scope.agentDir, "syntax.ts"), "export default (ctx) => {\n");
      await writeFile(userFile(scope.agentDir, "nodefault.ts"), "export const id = 'x';\n");
      await writeFile(
        userFile(scope.agentDir, "missing-dep.ts"),
        `import { x } from "not-installed-package";\nexport default () => ({ id: "bad", watch() { void x; }, stop() {} });\n`,
      );
      await writeFile(
        userFile(scope.agentDir, "factory-throws.ts"),
        `export default () => { throw new Error("boom"); };\n`,
      );
      await writeFile(
        userFile(scope.agentDir, "factory-io.ts"),
        `export default (ctx) => { ctx.log("too early"); return { id: "io", watch() {}, stop() {} }; };\n`,
      );
      await writeFile(userFile(scope.agentDir, "valid.ts"), userSource("valid"));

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
        "factory-io.ts:factory-failed",
        "factory-throws.ts:factory-failed",
        "missing-dep.ts:import-failed",
        "nodefault.ts:invalid-shape",
        "syntax.ts:import-failed",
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
      await writeFile(userFile(scope.agentDir, "user.ts"), userSource("same", "user"));
      const projectPath = projectFile(scope.projectDir, "proj.ts");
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
        builtins: [{ id: "same", factory: () => builtinSource, dir: scope.projectDir }],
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
  it("creates builtin sources through their factory with a live context", async () => {
    const scope = await makeScope();
    try {
      const contexts: Array<{ poll: unknown; dir: string }> = [];
      const snapshot = await loadWakeSources({
        agentDir: scope.agentDir,
        projectDir: scope.projectDir,
        sessionId: "s1",
        builtins: [
          {
            id: "factory-one",
            dir: join(scope.projectDir, "builtin-one"),
            factory: (ctx) => {
              contexts.push(ctx);
              return { id: "factory-one", watch() {}, stop() {} };
            },
          },
          {
            id: "throwing",
            dir: join(scope.projectDir, "builtin-throwing"),
            factory: () => {
              throw new Error("factory exploded");
            },
          },
          {
            id: "renamed",
            dir: join(scope.projectDir, "builtin-renamed"),
            factory: () => ({ id: "not-renamed", watch() {}, stop() {} }),
          },
        ],
      });

      expect(snapshot.loaded.map((source) => `${source.id}:${source.layer}`)).toEqual([
        "factory-one:builtin",
      ]);
      expect(contexts).toHaveLength(1);
      expect(typeof contexts[0]?.poll).toBe("function");
      expect(contexts[0]?.dir).toBe(join(scope.projectDir, "builtin-one"));
      expect(snapshot.skipped.map((entry) => entry.code)).toEqual([
        "factory-failed",
        "invalid-shape",
      ]);
      expect(snapshot.notices).toHaveLength(2);
      await Promise.all(snapshot.loaded.map((source) => source.stop()));
    } finally {
      await scope.root.dispose();
    }
  });
  it("loads a TypeScript source importing a workspace dependency and scaffolds package.json", async () => {
    const scope = await makeScope();
    try {
      const workspaceDir = join(scope.agentDir, "pretty-task");
      const depDir = join(workspaceDir, "node_modules", "fake-dep");
      await mkdir(depDir, { recursive: true });
      await writeFile(
        join(depDir, "package.json"),
        JSON.stringify({
          name: "fake-dep",
          version: "1.0.0",
          type: "module",
          exports: "./index.js",
        }),
      );
      await writeFile(join(depDir, "index.js"), "export const answer = 21;\n");
      await writeFile(
        userFile(scope.agentDir, "typed.ts"),
        [
          'import { answer } from "fake-dep";',
          'import type { WakeSource, WakeSourceContext } from "pi-pretty-task/wake-source";',
          "export default (ctx: WakeSourceContext): WakeSource => ({",
          '  id: "typed",',
          "  watch(emit) {",
          "    const doubled: number = answer * 2;",
          `    emit({ key: \`answer-\${doubled}\` });`,
          "  },",
          "  stop() {},",
          "});",
          "",
        ].join("\n"),
      );

      const snapshot = await loadWakeSources({
        agentDir: scope.agentDir,
        projectDir: scope.projectDir,
        sessionId: "s1",
      });
      expect(snapshot.loaded.map((source) => source.id)).toEqual(["typed"]);
      const events: string[] = [];
      snapshot.loaded[0]?.start((event) => events.push(event.key));
      expect(events).toEqual(["answer-42"]);
      await snapshot.loaded[0]?.stop();

      const manifest = JSON.parse(
        await readFile(join(workspaceDir, "package.json"), "utf8"),
      ) as Record<string, unknown>;
      expect(manifest).toEqual({
        private: true,
        type: "module",
        devDependencies: { "@types/node": "^24.0.0" },
      });
      const tsconfig = JSON.parse(await readFile(join(workspaceDir, "tsconfig.json"), "utf8")) as {
        compilerOptions?: { paths?: Record<string, string[]> };
      };
      expect(tsconfig.compilerOptions?.paths?.["pi-pretty-task/wake-source"]?.[0]).toContain(
        "contract.ts",
      );
      await expect(readFile(join(workspaceDir, "wake-source.d.ts"), "utf8")).rejects.toThrow();
    } finally {
      await scope.root.dispose();
    }
  });

  it("refreshes a plugin-generated tsconfig when the plugin path changes and leaves a user tsconfig alone", async () => {
    const scope = await makeScope();
    try {
      const workspaceDir = join(scope.agentDir, "pretty-task");
      await mkdir(workspaceDir, { recursive: true });
      await writeFile(
        join(workspaceDir, "tsconfig.json"),
        JSON.stringify({
          "//": WAKE_SOURCE_TSCONFIG_MARKER,
          compilerOptions: { paths: { "pi-pretty-task/wake-source": ["./old/contract.ts"] } },
        }),
      );
      await ensureWakeSourceWorkspace(workspaceDir);
      const refreshed = JSON.parse(await readFile(join(workspaceDir, "tsconfig.json"), "utf8")) as {
        compilerOptions?: { paths?: Record<string, string[]> };
      };
      const mapped = refreshed.compilerOptions?.paths?.["pi-pretty-task/wake-source"]?.[0] ?? "";
      expect(mapped).toContain("contract.ts");
      expect(mapped).not.toContain("./old/contract.ts");

      await writeFile(
        join(workspaceDir, "tsconfig.json"),
        JSON.stringify({ compilerOptions: { strict: false } }),
      );
      await ensureWakeSourceWorkspace(workspaceDir);
      const custom = JSON.parse(
        await readFile(join(workspaceDir, "tsconfig.json"), "utf8"),
      ) as unknown;
      expect(custom).toEqual({ compilerOptions: { strict: false } });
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
        userFile(scope.agentDir, "watcher.ts"),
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
        userFile(scope.agentDir, "stateful.ts"),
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

function wakeContext(order: string[]): WakeSourceContextController {
  return {
    disposeTimers: () => {
      order.push("timers");
    },
    dispose: () => {
      order.push("dispose");
    },
    flushState: async () => {
      order.push("flush");
    },
    reloadState: async () => undefined,
  } as unknown as WakeSourceContextController;
}

function loadedHandle(
  source: WakeSource,
  order: string[] = [],
  logs: string[] = [],
): LoadedWakeSource {
  return new LoadedWakeSource({
    source,
    layer: "user",
    context: wakeContext(order),
    now: () => 1000,
    log: (message) => logs.push(message),
  });
}

describe("wake source abort signal", () => {
  it("passes an un-aborted signal and aborts it before timers and stop(), calling stop once", async () => {
    const order: string[] = [];
    let seen: AbortSignal | undefined;
    const source: WakeSource = {
      id: "signals",
      watch(_emit, signal) {
        seen = signal;
        order.push(`watch:${String(signal?.aborted)}`);
        signal?.addEventListener("abort", () => {
          order.push("abort");
        });
      },
      stop() {
        order.push("stop");
      },
    };
    const handle = loadedHandle(source, order);

    handle.start(() => undefined);
    expect(seen).toBeInstanceOf(AbortSignal);
    expect(seen?.aborted).toBe(false);
    await handle.stop();
    expect(seen?.aborted).toBe(true);
    expect(order).toEqual(["watch:false", "abort", "timers", "stop", "dispose", "flush"]);

    await handle.stop();
    expect(order).toEqual(["watch:false", "abort", "timers", "stop", "dispose", "flush"]);
  });

  it("keeps a one-argument watch source working", async () => {
    const events: string[] = [];
    const source: WakeSource = {
      id: "legacy",
      watch(emit) {
        emit({ key: "first" });
      },
      stop() {
        events.push("stop");
      },
    };
    const handle = loadedHandle(source);
    handle.start((event) => {
      events.push(`emit:${event.key}`);
    });
    await handle.stop();
    expect(events).toEqual(["emit:first", "stop"]);
  });

  it("logs watch failures before stop but ignores a rejection after stop", async () => {
    const logs: string[] = [];
    const throwing = loadedHandle(
      {
        id: "throws",
        watch() {
          throw new Error("sync boom");
        },
        stop() {},
      },
      [],
      logs,
    );
    throwing.start(() => undefined);
    expect(logs.some((line) => line.includes("watch failed") && line.includes("sync boom"))).toBe(
      true,
    );

    let rejectRunning: ((error: unknown) => void) | undefined;
    const running = loadedHandle(
      {
        id: "rejects",
        watch() {
          return new Promise<void>((_resolve, reject) => {
            rejectRunning = reject;
          });
        },
        stop() {},
      },
      [],
      logs,
    );
    running.start(() => undefined);
    rejectRunning?.(new Error("async boom"));
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
    expect(logs.some((line) => line.includes("watch failed") && line.includes("async boom"))).toBe(
      true,
    );

    let rejectStopped: ((error: unknown) => void) | undefined;
    const stopped = loadedHandle(
      {
        id: "stopped",
        watch() {
          return new Promise<void>((_resolve, reject) => {
            rejectStopped = reject;
          });
        },
        stop() {},
      },
      [],
      logs,
    );
    stopped.start(() => undefined);
    await stopped.stop();
    rejectStopped?.(new Error("aborted"));
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
    expect(logs.some((line) => line.includes("aborted"))).toBe(false);
  });

  it("does not wait on stop() for a watch promise that never settles", async () => {
    const pending = loadedHandle({
      id: "pending",
      watch() {
        return new Promise<void>(() => undefined);
      },
      stop() {},
    });
    pending.start(() => undefined);
    const outcome = await Promise.race([
      pending.stop().then(() => "stopped"),
      new Promise<string>((resolve) => {
        setImmediate(() => {
          resolve("waiting");
        });
      }),
    ]);
    expect(outcome).toBe("stopped");
  });

  it("discards an unstarted handle without calling watch or stop", async () => {
    let watched = false;
    let stopped = false;
    const handle = loadedHandle({
      id: "duplicate",
      watch() {
        watched = true;
      },
      stop() {
        stopped = true;
      },
    });
    await handle.discard();
    expect(watched).toBe(false);
    expect(stopped).toBe(false);
  });

  it("gives the replacement handle a fresh signal on reload", async () => {
    const signals: AbortSignal[] = [];
    const source: WakeSource = {
      id: "reloaded",
      watch(_emit, signal) {
        if (signal !== undefined) signals.push(signal);
      },
      stop() {},
    };
    const first = loadedHandle(source);
    first.start(() => undefined);
    await first.stop();

    const second = loadedHandle(source);
    second.start(() => undefined);
    expect(signals).toHaveLength(2);
    expect(signals[0]?.aborted).toBe(true);
    expect(signals[1]?.aborted).toBe(false);
    expect(signals[1]).not.toBe(signals[0]);
    await second.stop();
    expect(signals[1]?.aborted).toBe(true);
  });
});

describe("wake source loader exclusive declaration", () => {
  it("carries exclusive true on handles and entries and leaves shared sources unmarked", async () => {
    const scope = await makeScope();
    try {
      const source = (id: string, exclusive?: boolean) =>
        `export default () => ({ id: ${JSON.stringify(id)}, ${
          exclusive === undefined ? "" : `exclusive: ${String(exclusive)},`
        } watch() {}, stop() {} });\n`;
      await writeFile(userFile(scope.agentDir, "ex.ts"), source("ex", true));
      await writeFile(userFile(scope.agentDir, "shared.ts"), source("shared", false));
      await writeFile(userFile(scope.agentDir, "plain.ts"), source("plain"));
      const snapshot = await loadWakeSources({
        agentDir: scope.agentDir,
        projectDir: scope.projectDir,
        sessionId: "s1",
      });
      expect(snapshot.loaded.map((handle) => [handle.id, handle.exclusive])).toEqual([
        ["ex", true],
        ["plain", false],
        ["shared", false],
      ]);
      const ex = snapshot.entries.find((entry) => entry.id === "ex");
      const shared = snapshot.entries.find((entry) => entry.id === "shared");
      const plain = snapshot.entries.find((entry) => entry.id === "plain");
      expect(ex?.exclusive).toBe(true);
      expect(shared?.exclusive).toBeUndefined();
      expect(plain?.exclusive).toBeUndefined();
      expect(shared !== undefined && "exclusive" in shared).toBe(false);
      await Promise.all(snapshot.loaded.map((handle) => handle.stop()));
    } finally {
      await scope.root.dispose();
    }
  });
});
