/**
 * `/pretty-task-test-source` (ADR-0061): read-only inspection shares the
 * panel's source view, rejects broken arguments and trust-pending sources,
 * and `--listen` runs a bounded isolated trial with visible boundaries.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it } from "vitest";

import {
  projectWakeSourcesDirectory,
  readWakePresence,
  sourceStatePath,
  userWakeSourcesDirectory,
  writeWakePresence,
} from "../../src/sources/index.js";
import type { EventRuntime } from "../../src/tasks/loop/event-runtime.js";
import type { LoopTasks } from "../../src/tasks/loop/loop-tasks.js";
import { registerSourceCommands, TEST_SOURCE_COMMAND } from "../../src/ui/source-commands.js";
import {
  readWakeSourceView,
  wakeSourceListenerText,
  wakeSourceStateText,
} from "../../src/ui/wake-source-view.js";
import { createHarness } from "../support/extension-harness.js";
import { makeTempDir, waitFor } from "../support/processes.js";

const cleanup: Array<() => Promise<void>> = [];
const markers: string[] = [];

afterEach(async () => {
  for (const key of markers.splice(0)) {
    delete (globalThis as Record<string, unknown>)[key];
  }
  while (cleanup.length > 0) await cleanup.pop()?.();
});

interface TestScope {
  readonly projectDir: string;
  readonly agentDir: string;
  readonly turn: { readonly cwd: string; readonly sessionId: string };
  readonly markerKey: string;
  events(): string[];
}

async function setup(): Promise<TestScope> {
  const root = await makeTempDir();
  cleanup.push(() => root.dispose());
  const projectDir = join(root.path, "project");
  const agentDir = join(root.path, "agent");
  await mkdir(userWakeSourcesDirectory(agentDir), { recursive: true });
  await mkdir(projectWakeSourcesDirectory(projectDir), { recursive: true });
  const markerKey = `__piPrettyTaskTestSourceCommand_${String(Math.random()).slice(2)}`;
  (globalThis as Record<string, unknown>)[markerKey] = [];
  markers.push(markerKey);
  const turn = { cwd: projectDir, sessionId: "s1" };
  return {
    projectDir,
    agentDir,
    turn,
    markerKey,
    events: () => (globalThis as Record<string, unknown>)[markerKey] as string[],
  };
}

const userFile = (scope: TestScope, name: string) =>
  join(userWakeSourcesDirectory(scope.agentDir), name);
const projectFile = (scope: TestScope, name: string) =>
  join(projectWakeSourcesDirectory(scope.projectDir), name);

describe("pretty-task-test-source command", () => {
  it("shows found, pending, skipped and failed sources read-only and resolves unloaded files by name", async () => {
    const scope = await setup();
    const key = JSON.stringify(scope.markerKey);
    const readerFile = userFile(scope, "reader.ts");
    await writeFile(
      readerFile,
      `globalThis[${key}] ??= [];
globalThis[${key}].push("reader:import");
export default (ctx) => ({
  id: "reader",
  describe: "reads things",
  watch(emit) {
    globalThis[${key}].push("reader:watch");
    ctx.state.set({ cursor: 9 });
    emit({ key: "should-not-emit" });
  },
  stop() {
    globalThis[${key}].push("reader:stop");
  },
});
`,
    );
    const projectSource = projectFile(scope, "proj.ts");
    await writeFile(
      projectSource,
      `globalThis[${key}] ??= [];
globalThis[${key}].push("proj:import");
export default () => ({
  id: "proj",
  watch() { globalThis[${key}].push("proj:watch"); },
  stop() {},
});
`,
    );
    const badFile = userFile(scope, "bad.ts");
    await writeFile(badFile, "export default (ctx) => {\n");
    const missingDepFile = userFile(scope, "missing-dep.ts");
    await writeFile(
      missingDepFile,
      'import "definitely-missing-package-xyz";\nexport default () => ({ id: "missing-dep", watch() {}, stop() {} });\n',
    );
    const dupOne = userFile(scope, "dup1.ts");
    await writeFile(
      dupOne,
      'export default () => ({ id: "dup", describe: "first", watch() {}, stop() {} });\n',
    );
    const dupTwo = userFile(scope, "dup2.ts");
    await writeFile(
      dupTwo,
      'export default () => ({ id: "dup", describe: "second", watch() {}, stop() {} });\n',
    );

    const harness = createHarness(scope.turn, {
      agentDir: scope.agentDir,
      projectDir: scope.projectDir,
    });
    cleanup.push(() => harness.shutdownSession(scope.turn));
    await harness.startSession();
    expect(harness.commandNames).toContain(TEST_SOURCE_COMMAND);
    expect(harness.commandNames).not.toContain("test-source");

    await harness.runCommand(TEST_SOURCE_COMMAND, "reader", scope.turn);
    const found = harness.notifications.at(-1);
    expect(found?.level).toBe("info");
    expect(found?.message).toContain("id: reader");
    expect(found?.message).toContain("layer: user");
    expect(found?.message).toContain(`file: ${readerFile}`);
    expect(found?.message).toContain("describe: reads things");
    expect(found?.message).toContain("state: found");
    expect(found?.message).toContain("listeners: idle (none)");
    expect(found?.message).toContain("last event: never");
    expect(found?.message).toContain("last error: none");
    expect(scope.events()).toEqual(["reader:import"]);
    expect(scope.events()).not.toContain("proj:import");

    // A second read reuses the runtime snapshot without importing or watching again.
    scope.events().length = 0;
    await harness.runCommand(TEST_SOURCE_COMMAND, "reader", scope.turn);
    expect(scope.events()).toEqual([]);
    await expect(
      readFile(sourceStatePath({ cwd: scope.projectDir, sessionId: "s1" }, "reader"), "utf8"),
    ).rejects.toThrow();

    await harness.runCommand(TEST_SOURCE_COMMAND, "proj", scope.turn);
    const pending = harness.notifications.at(-1);
    expect(pending?.level).toBe("warning");
    expect(pending?.message).toContain("id: proj.ts");
    expect(pending?.message).toContain(`file: ${projectSource}`);
    expect(pending?.message).toContain("state: pending confirmation");
    expect(pending?.message).toContain("code: trust-required");
    expect(pending?.message).toContain("reason: project source needs trust");
    expect(pending?.message).toContain(`Next: /pretty-task-trust-source ${projectSource}`);
    expect(scope.events()).not.toContain("proj:import");

    await harness.runCommand(TEST_SOURCE_COMMAND, "proj --listen 5", scope.turn);
    const refused = harness.notifications.at(-1);
    expect(refused?.level).toBe("warning");
    expect(refused?.message).toContain('Cannot trial wake source "proj.ts": pending confirmation');
    expect(refused?.message).toContain("code: trust-required");
    expect(refused?.message).toContain(`Next: /pretty-task-trust-source ${projectSource}`);
    expect(refused?.message).not.toContain("Trial warning:");
    expect(scope.events()).not.toContain("proj:watch");
    expect(scope.events()).not.toContain("proj:import");

    await harness.runCommand(TEST_SOURCE_COMMAND, "bad", scope.turn);
    const bad = harness.notifications.at(-1);
    expect(bad?.level).toBe("warning");
    expect(bad?.message).toContain(`file: ${badFile}`);
    expect(bad?.message).toContain("code: import-failed");
    expect(bad?.message).toContain("state: load failed:");
    expect(bad?.message).toContain(
      "Next: fix the import or dependency error, then run /pretty-task-reload-sources.",
    );

    await harness.runCommand(TEST_SOURCE_COMMAND, "missing-dep", scope.turn);
    const missingDep = harness.notifications.at(-1);
    expect(missingDep?.level).toBe("warning");
    expect(missingDep?.message).toContain("code: import-failed");
    expect(missingDep?.message).toContain("definitely-missing-package-xyz");

    await harness.runCommand(TEST_SOURCE_COMMAND, "dup", scope.turn);
    const duplicate = harness.notifications.at(-1);
    expect(duplicate?.level).toBe("warning");
    expect(duplicate?.message).toContain('state: skipped: id "dup" is already provided by user');
    expect(duplicate?.message).toContain("code: duplicate-id");
    expect(duplicate?.message).toContain(
      "Next: fix the source and run /pretty-task-reload-sources.",
    );

    await harness.runCommand(TEST_SOURCE_COMMAND, "nope", scope.turn);
    const unknown = harness.notifications.at(-1);
    expect(unknown?.level).toBe("warning");
    expect(unknown?.message).toContain('No wake source with id "nope".');
    expect(unknown?.message).toContain("Discovered sources:");
    expect(unknown?.message).toContain("reader");
    expect(unknown?.message).toContain("proj.ts");
    expect(unknown?.message).toContain(
      "Discovered sources: github, github-pr, github-issue, bad.ts, dup, missing-dep.ts, reader, proj.ts",
    );
    expect(unknown?.message).toContain("/pretty-task-reload-sources");
    expect(unknown?.message).toContain("/pretty-task-trust-source <path>");

    await rm(readerFile);
    await harness.runCommand(TEST_SOURCE_COMMAND, "reader --listen 5", scope.turn);
    const missing = harness.notifications.at(-1);
    expect(missing?.level).toBe("warning");
    expect(missing?.message).toContain(
      'Could not start trial for wake source "reader": read-failed: could not read source file:',
    );
    expect(missing?.message).toContain(
      "Next: check the source path and run /pretty-task-reload-sources.",
    );
    expect(scope.events()).not.toContain("reader:watch");
  });

  it("validates arguments without starting anything", async () => {
    const scope = await setup();
    const harness = createHarness(scope.turn, {
      agentDir: scope.agentDir,
      projectDir: scope.projectDir,
    });
    cleanup.push(() => harness.shutdownSession(scope.turn));
    await harness.startSession();

    const badArgs = [
      "",
      "--listen",
      "--listen 5",
      "reader --listen",
      "reader --listen 0",
      "reader --listen -1",
      "reader --listen 1.5",
      "reader --listen 601",
      "reader --listen abc",
      "reader --other",
      "reader extra",
      "reader --listen 5 extra",
    ];
    for (const args of badArgs) {
      await harness.runCommand(TEST_SOURCE_COMMAND, args, scope.turn);
      const note = harness.notifications.at(-1);
      expect(note?.level, args).toBe("warning");
      expect(note?.message, args).toContain(
        "Usage: /pretty-task-test-source <id> [--listen <seconds>]",
      );
      expect(note?.message, args).toContain("Discovered sources: github");
      if (args === "reader --listen 5 extra") {
        expect(note?.message, args).toContain('Unexpected extra argument "extra"');
      } else if (args.startsWith("reader --listen ")) {
        expect(note?.message, args).toContain(
          "--listen <seconds> must be an integer from 1 to 600",
        );
      }
    }
    expect(scope.events()).toEqual([]);
  });

  it("runs --listen in isolation while a real listener keeps its state and stops only the trial", async () => {
    const scope = await setup();
    const key = JSON.stringify(scope.markerKey);
    const liveFile = userFile(scope, "live.ts");
    await writeFile(
      liveFile,
      `let loads = 0;
export default (ctx) => {
  loads += 1;
  const instance = loads;
  return {
    id: "live",
    describe: "live source",
    watch(emit) {
      const marker = globalThis[${key}];
      marker.push("live:watch:" + instance + ":" + JSON.stringify(ctx.state.get()));
      const watches = marker.filter((line) => line.startsWith("live:watch:")).length;
      if (watches > 1) {
        ctx.state.set({ cursor: 99 });
        emit({ key: "trial-key" });
      }
      if (ctx.state.get() === undefined) ctx.state.set({ cursor: 10 });
      return Promise.resolve();
    },
    stop() {
      globalThis[${key}].push("live:stop:" + instance);
    },
  };
};
`,
    );
    const harness = createHarness(scope.turn, {
      agentDir: scope.agentDir,
      projectDir: scope.projectDir,
    });
    cleanup.push(() => harness.shutdownSession(scope.turn));
    await harness.startSession();
    const created = await harness.call(
      "pretty_task_loop_create_event",
      { source: "live", prompt: "watch live" },
      scope.turn,
    );
    const loopId = (created.details as { id: string }).id;
    await harness.call("pretty_task_loop_listen", { id: loopId }, scope.turn);
    const statePath = sourceStatePath({ cwd: scope.projectDir, sessionId: "s1" }, "live");
    await waitFor("real watch", () =>
      scope.events().some((line) => line.startsWith("live:watch:")),
    );
    await waitFor("real cursor file", async () => {
      try {
        return (await readFile(statePath, "utf8")).includes('"cursor": 10');
      } catch {
        return false;
      }
    });
    const stateBefore = await readFile(statePath, "utf8");

    const beforeNotifications = harness.notifications.length;
    await harness.runCommand(TEST_SOURCE_COMMAND, "live --listen 5", scope.turn);
    const emitted = harness.notifications.slice(beforeNotifications);
    expect(emitted).toHaveLength(2);
    expect(emitted[0]?.message).toContain("Trial warning:");
    expect(emitted[0]?.message).toContain("real network/API calls");
    expect(emitted[0]?.message).toContain("cursor not saved");
    expect(emitted[0]?.message).toContain("no loop is woken");
    expect(emitted[0]?.message).toContain("existing listeners keep running");
    expect(emitted[1]?.message).toContain("Trial source: live [user]");
    expect(emitted[1]?.message).toContain("watch: returned before timeout");
    expect(emitted[1]?.message).toContain("trial-key");
    expect(emitted[1]?.message).toContain("Reminder: watch() may make real network/API calls");

    const events = scope.events();
    expect(events.filter((line) => line.startsWith("live:watch:"))).toEqual([
      "live:watch:1:undefined",
      "live:watch:1:undefined",
    ]);
    expect(events.filter((line) => line.startsWith("live:stop:"))).toEqual(["live:stop:1"]);
    expect(await readFile(statePath, "utf8")).toBe(stateBefore);
  });

  it("merges loop activity and listeners into the shared source view", async () => {
    const events = {
      wakeSources: async () => ({
        sources: [
          {
            id: "mail",
            layer: "user",
            file: "/src/mail.ts",
            status: "loaded",
            describe: "Mail",
          },
          {
            layer: "project",
            file: "/p/proj.ts",
            status: "pending",
            code: "trust-required",
            reason: "project source needs trust",
          },
        ],
        listeners: [
          { sessionId: "s1", sourceId: "mail" },
          { sessionId: "other1234", sourceId: "mail" },
        ],
        dependencies: [],
      }),
    } as unknown as EventRuntime;
    const loops = {
      list: async () => [
        {
          task: {
            kind: "event-loop",
            trigger: { source: "mail" },
            lastEventAt: 1000,
            lastError: "provider timed out",
            lastFailureAt: 2000,
          },
        },
        {
          task: {
            kind: "event-loop",
            trigger: { source: "mail" },
            lastError: "older error",
            lastFailureAt: 500,
          },
        },
      ],
    } as unknown as LoopTasks;
    const view = await readWakeSourceView(events, loops, {
      cwd: "/work",
      sessionId: "s1",
    });
    expect(view.sources[0]).toMatchObject({
      id: "mail",
      sourceId: "mail",
      layer: "user",
      file: "/src/mail.ts",
      state: "found",
      describe: "Mail",
      listeners: ["s1", "other1234"],
      lastEventAt: 1000,
      lastError: "provider timed out",
    });
    expect(wakeSourceStateText(view.sources[0] ?? { state: "found" })).toBe("found");
    expect(wakeSourceListenerText(view.sources[0]?.listeners ?? [], "s1")).toBe(
      "this session, @other1",
    );
    expect(view.sources[1]).toMatchObject({
      id: "proj.ts",
      layer: "project",
      file: "/p/proj.ts",
      state: "pending",
      code: "trust-required",
      reason: "project source needs trust",
      listeners: [],
    });
    expect(
      wakeSourceStateText(
        view.sources[1] ?? {
          state: "pending",
          reason: "project source needs trust",
        },
      ),
    ).toBe("pending confirmation");
  });
  it("shows one shared-view row per params instance with its own listeners and activity", async () => {
    const events = {
      wakeSources: async () => ({
        sources: [
          {
            id: "mail",
            layer: "user",
            file: "/src/mail.ts",
            status: "loaded",
            describe: "Mail",
          },
        ],
        listeners: [
          { sessionId: "s1", sourceId: "mail", params: { b: 2, a: 1 } },
          { sessionId: "s2", sourceId: "mail", params: { a: 1, b: 2 } },
          { sessionId: "s1", sourceId: "mail" },
        ],
        dependencies: [],
      }),
    } as unknown as EventRuntime;
    const loops = {
      list: async () => [
        {
          task: {
            kind: "event-loop",
            trigger: { source: "mail" },
            params: { b: 2, a: 1 },
            lastEventAt: 3000,
            lastError: "instance failed",
            lastFailureAt: 4000,
          },
        },
        {
          task: {
            kind: "event-loop",
            trigger: { source: "mail" },
            lastEventAt: 1000,
          },
        },
      ],
    } as unknown as LoopTasks;
    const view = await readWakeSourceView(events, loops, {
      cwd: "/work",
      sessionId: "s1",
    });
    expect(view.sources).toHaveLength(2);
    expect(view.sources[0]).toMatchObject({
      id: "mail",
      listeners: ["s1", "s2"],
      params: { b: 2, a: 1 },
      lastEventAt: 3000,
      lastError: "instance failed",
    });
    expect(view.sources[1]).toMatchObject({
      id: "mail",
      listeners: ["s1"],
      lastEventAt: 1000,
    });
    expect(view.sources[1]?.params).toBeUndefined();
  });

  it("reports workspace dependency failures from the shared read model", async () => {
    const handlers = new Map<
      string,
      (args: string, ctx: ExtensionCommandContext) => Promise<void> | void
    >();
    const pi = {
      registerCommand(
        name: string,
        command: { handler: (args: string, ctx: ExtensionCommandContext) => Promise<void> | void },
      ) {
        handlers.set(name, command.handler);
      },
    } as unknown as ExtensionAPI;
    const notifications: Array<{ message: string; level: string }> = [];
    const ctx = {
      cwd: "/work/project",
      sessionManager: { getSessionId: () => "s1" },
      ui: {
        notify(message: string, level: string) {
          notifications.push({ message, level });
        },
      },
    } as unknown as ExtensionCommandContext;
    const events = {
      wakeSources: async () => ({
        sources: [],
        listeners: {},
        dependencies: [
          { workspaceDir: "/work/ws", ran: true, ok: false, detail: "npm ERR! offline" },
        ],
      }),
    } as unknown as EventRuntime;
    const loops = { list: async () => [] } as unknown as LoopTasks;
    registerSourceCommands(pi, {
      events,
      loops,
      agentDir: "/work/agent",
      projectDir: "/work/project",
    });
    const handler = handlers.get(TEST_SOURCE_COMMAND);
    expect(handler).toBeDefined();
    await handler?.("missing", ctx);
    expect(notifications).toHaveLength(1);
    expect(notifications[0]?.level).toBe("warning");
    expect(notifications[0]?.message).toContain('No wake source with id "missing".');
    expect(notifications[0]?.message).toContain(
      "Workspace dependencies install failed: /work/ws: npm ERR! offline",
    );
    expect(notifications[0]?.message).toContain(
      "Next: fix the workspace package.json and run /pretty-task-reload-sources.",
    );
  });
});

describe("pretty-task-test-source exclusive notice", () => {
  it("shows the shared notice read-only and in --listen without blocking or writing presence", async () => {
    const scope = await setup();
    const key = JSON.stringify(scope.markerKey);
    await writeFile(
      userFile(scope, "ex.ts"),
      `export default () => ({
  id: "ex",
  describe: "fixed port source",
  exclusive: true,
  watch() {
    globalThis[${key}].push("ex:watch");
    return Promise.resolve();
  },
  stop() {},
});
`,
    );
    await writeWakePresence(scope.agentDir, {
      sessionId: "other1234",
      pid: process.pid,
      sourceId: "ex",
    });
    const harness = createHarness(scope.turn, {
      agentDir: scope.agentDir,
      projectDir: scope.projectDir,
    });
    cleanup.push(() => harness.shutdownSession(scope.turn));
    await harness.startSession();

    const notice =
      'exclusive wake source "ex": another session is already listening (@other1); listening is still allowed (not blocked)';
    await harness.runCommand(TEST_SOURCE_COMMAND, "ex", scope.turn);
    const readOnly = harness.notifications.at(-1);
    expect(readOnly?.level).toBe("warning");
    expect(readOnly?.message).toContain(`Notice: ${notice}`);
    expect(readOnly?.message).toContain("state: found");
    expect(readOnly?.message).toContain("listeners: listening (@other1)");
    expect(scope.events()).toEqual([]);

    const before = harness.notifications.length;
    await harness.runCommand(TEST_SOURCE_COMMAND, "ex --listen 1", scope.turn);
    const emitted = harness.notifications.slice(before);
    expect(emitted).toHaveLength(2);
    expect(emitted[0]?.level).toBe("warning");
    expect(emitted[0]?.message).toContain("Trial warning:");
    expect(emitted[0]?.message).toContain(`Notice: ${notice}`);
    expect(emitted[1]?.level).toBe("warning");
    expect(emitted[1]?.message).toContain("Trial source: ex [user]");
    expect(emitted[1]?.message).toContain(`Notice: ${notice}`);
    expect(scope.events()).toContain("ex:watch");
    expect(await readWakePresence(scope.agentDir)).toEqual([
      { sessionId: "other1234", pid: process.pid, sourceId: "ex" },
    ]);
  });
});
