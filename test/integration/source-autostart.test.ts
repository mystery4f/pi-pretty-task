/**
 * Source autostart declaration, end to end (ADR-0070): a real loader reads a
 * `.ts` source and its `<stem>.autostart.json` beside it, and a real EventRuntime
 * evaluates the declaration on `attach` and at the end of `reload` — creating and
 * arming a loop when the condition holds, unlistening a listening loop when it
 * stops holding (record kept), and never throwing out of attach/reload on a
 * failure. Uses the real LoopTasks store and the real loader against temp dirs.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { userWakeSourcesDirectory } from "../../src/sources/index.js";
import type { TaskScope } from "../../src/tasks/base/runtime-state.js";
import type { EventLoopTask } from "../../src/tasks/base/task.js";
import { TaskSessions } from "../../src/tasks/base/task-sessions.js";
import { EventRuntime } from "../../src/tasks/loop/event-runtime.js";
import { LoopTasks, type LoopTaskView } from "../../src/tasks/loop/loop-tasks.js";
import type { WakeDesk } from "../../src/tasks/loop/wake-desk.js";
import { makeTempDir } from "../support/processes.js";

const cleanup: Array<() => Promise<void>> = [];
const envMarkers: string[] = [];

afterEach(async () => {
  for (const key of envMarkers.splice(0)) delete process.env[key];
  while (cleanup.length > 0) await cleanup.pop()?.();
});

const wakeDesk = { isBusy: () => false, flush: async () => undefined } as unknown as WakeDesk;

const SOURCE_TEXT = `export default () => ({
  id: "job",
  watch() {},
  stop() {},
});\n`;

async function setup(sourceText: string = SOURCE_TEXT) {
  const root = await makeTempDir();
  cleanup.push(() => root.dispose());
  const agentDir = join(root.path, "agent");
  const projectDir = join(root.path, "project");
  await mkdir(userWakeSourcesDirectory(agentDir), { recursive: true });
  await mkdir(projectDir, { recursive: true });
  const scope: TaskScope = { cwd: projectDir, sessionId: "s1" };
  const sessions = new TaskSessions({ now: () => Date.now() });
  const loops = new LoopTasks({ sessions });
  await loops.attach(scope);
  const logs: string[] = [];
  const runtime = new EventRuntime({
    loops,
    wakes: wakeDesk,
    agentDir,
    projectDir,
    log: (message) => logs.push(message),
  });
  cleanup.push(async () => {
    await runtime.shutdown();
  });
  const sourcePath = join(userWakeSourcesDirectory(agentDir), "job.ts");
  const autostartPath = join(userWakeSourcesDirectory(agentDir), "job.autostart.json");
  async function writeSource(): Promise<void> {
    await writeFile(sourcePath, sourceText);
  }
  async function writeDeclaration(body: unknown): Promise<void> {
    await writeFile(autostartPath, JSON.stringify(body));
  }
  async function eventLoops(): Promise<LoopTaskView[]> {
    return (await loops.list(scope)).filter((view) => view.task.kind === "event-loop");
  }
  async function listing() {
    return (await runtime.wakeSources(scope)).sources.find((source) => source.id === "job");
  }
  return {
    root,
    agentDir,
    projectDir,
    scope,
    loops,
    runtime,
    sourcePath,
    autostartPath,
    writeSource,
    writeDeclaration,
    eventLoops,
    listing,
    logs,
  };
}

function asEventLoop(view: LoopTaskView | undefined): EventLoopTask {
  if (view === undefined || view.task.kind !== "event-loop") throw new Error("expected event loop");
  return view.task;
}

describe("source autostart on attach", () => {
  it("creates and arms a loop when the path condition holds, and reports it in the listing", async () => {
    const s = await setup();
    const flag = join(s.scope.cwd, "flagdir");
    await mkdir(flag, { recursive: true });
    await s.writeSource();
    await s.writeDeclaration({ when: { path: "flagdir" }, loop: { prompt: "watch it" } });

    await s.runtime.attach(s.scope);

    const loops = await s.eventLoops();
    expect(loops).toHaveLength(1);
    const task = asEventLoop(loops[0]);
    expect(task.autoStartFile).toBe(s.autostartPath);
    expect(task.listening).toBe(true);
    expect(task.prompt).toBe("watch it");

    const source = await s.listing();
    expect(source).toBeDefined();
    expect(source?.autostart).toEqual({ status: "ok", met: true, loopId: task.id });
  });

  it("creates no loop when the condition does not hold, and reports met: false", async () => {
    const s = await setup();
    await s.writeSource();
    await s.writeDeclaration({ when: { path: "missingdir" }, loop: { prompt: "watch it" } });

    await s.runtime.attach(s.scope);

    expect(await s.eventLoops()).toHaveLength(0);
    expect((await s.listing())?.autostart).toEqual({ status: "ok", met: false });
  });

  it("arms an existing running loop that is not listening but leaves a paused one alone", async () => {
    const s = await setup();
    const flag = join(s.scope.cwd, "flagdir");
    await mkdir(flag, { recursive: true });
    await s.writeSource();
    await s.writeDeclaration({ when: { path: "flagdir" }, loop: { prompt: "watch it" } });

    const running = await s.loops.createEvent({
      ...s.scope,
      source: "job",
      prompt: "watch it",
      autoStartFile: s.autostartPath,
    });
    const paused = await s.loops.createEvent({
      ...s.scope,
      source: "job",
      prompt: "paused one",
      autoStartFile: join(s.agentDir, "other.autostart.json"),
    });
    await s.loops.update({ ...s.scope, id: paused.task.id, action: "pause" });

    await s.runtime.attach(s.scope);

    expect(asEventLoop(await s.loops.get(s.scope, running.task.id)).listening).toBe(true);
    const stillPaused = asEventLoop(await s.loops.get(s.scope, paused.task.id));
    expect(stillPaused.status).toBe("paused");
    expect(stillPaused.listening).toBe(false);
  });

  it("honours an env condition and reports an invalid declaration without skipping the source", async () => {
    const env = await setup();
    const key = `PI_PRETTY_TASK_AUTOSTART_${String(Math.random()).slice(2)}`;
    process.env[key] = "on";
    envMarkers.push(key);
    await env.writeSource();
    await env.writeDeclaration({ when: { env: key }, loop: { prompt: "go" } });
    await env.runtime.attach(env.scope);
    expect(await env.eventLoops()).toHaveLength(1);

    const bad = await setup();
    await bad.writeSource();
    await writeFile(bad.autostartPath, '{"loop":{}}');
    await bad.runtime.attach(bad.scope);
    const source = await bad.listing();
    expect(source?.status).toBe("loaded");
    expect(source?.autostart?.status).toBe("invalid");
    expect(await bad.eventLoops()).toHaveLength(0);
  });

  it("never throws on a create failure and surfaces it as autostart.problem", async () => {
    const s = await setup();
    const flag = join(s.scope.cwd, "flagdir");
    await mkdir(flag, { recursive: true });
    await s.writeSource();
    // Both guard keys: the loop-create path refuses it, so the autostart must
    // catch that and keep attach alive with a problem on the listing.
    await s.writeDeclaration({
      when: { path: "flagdir" },
      loop: { prompt: "go", guard: { path: ".x", command: "ls" } },
    });

    await expect(s.runtime.attach(s.scope)).resolves.toBeUndefined();
    expect(await s.eventLoops()).toHaveLength(0);
    const source = await s.listing();
    expect(source?.autostart?.status).toBe("ok");
    if (source?.autostart?.status === "ok") expect(source.autostart.problem).toBeDefined();
  });

  it("keeps the created loop and records a problem when listening fails", async () => {
    const s = await setup();
    const flag = join(s.scope.cwd, "flagdir");
    await mkdir(flag, { recursive: true });
    await s.writeSource();
    await s.writeDeclaration({ when: { path: "flagdir" }, loop: { prompt: "go" } });
    s.runtime.listen = async () => {
      throw new Error("listen boom");
    };

    await s.runtime.attach(s.scope);

    const loops = await s.eventLoops();
    expect(loops).toHaveLength(1);
    expect(asEventLoop(loops[0]).listening).toBe(false);
    const source = await s.listing();
    expect(source?.autostart?.status).toBe("ok");
    if (source?.autostart?.status === "ok") {
      expect(source.autostart.loopId).toBe(asEventLoop(loops[0]).id);
      expect(source.autostart.problem).toContain("listen boom");
    }
  });
});

describe("source autostart on reload", () => {
  it("builds the loop when the condition turns true and unlistens (keeping the record) when it turns false", async () => {
    const s = await setup();
    await s.writeSource();
    await s.writeDeclaration({ when: { path: "flagdir" }, loop: { prompt: "go" } });

    await s.runtime.attach(s.scope);
    expect(await s.eventLoops()).toHaveLength(0);

    const flag = join(s.scope.cwd, "flagdir");
    await mkdir(flag, { recursive: true });
    const turnedOn = await s.runtime.reload(s.scope);
    expect(turnedOn.ok).toBe(true);
    const created = await s.eventLoops();
    expect(created).toHaveLength(1);
    const id = asEventLoop(created[0]).id;
    expect(asEventLoop(created[0]).listening).toBe(true);

    // The source module is reused on the second reload; the declaration is still
    // read and carried, so the now-false condition unlistens the loop.
    await rm(flag, { recursive: true });
    const turnedOff = await s.runtime.reload(s.scope);
    expect(turnedOff.ok).toBe(true);
    const after = await s.eventLoops();
    expect(after).toHaveLength(1);
    expect(asEventLoop(after[0]).id).toBe(id);
    expect(asEventLoop(after[0]).listening).toBe(false);
    expect((await s.listing())?.autostart).toEqual({ status: "ok", met: false, loopId: id });
  });

  it("does not rewrite an existing auto loop when the declaration prompt changes, and recreates it after the loop is deleted", async () => {
    const s = await setup();
    const flag = join(s.scope.cwd, "flagdir");
    await mkdir(flag, { recursive: true });
    await s.writeSource();
    await s.writeDeclaration({ when: { path: "flagdir" }, loop: { prompt: "original" } });

    await s.runtime.attach(s.scope);
    const first = await s.eventLoops();
    expect(first).toHaveLength(1);
    const id = asEventLoop(first[0]).id;
    expect(asEventLoop(first[0]).prompt).toBe("original");

    await s.writeDeclaration({ when: { path: "flagdir" }, loop: { prompt: "changed" } });
    await s.runtime.reload(s.scope);
    const still = await s.eventLoops();
    expect(still).toHaveLength(1);
    expect(asEventLoop(still[0]).id).toBe(id);
    expect(asEventLoop(still[0]).prompt).toBe("original");

    // Deleting the loop while the declaration still holds: the next reload builds it again.
    await s.loops.delete(s.scope, id);
    await s.runtime.reload(s.scope);
    const rebuilt = await s.eventLoops();
    expect(rebuilt).toHaveLength(1);
    expect(asEventLoop(rebuilt[0]).id).not.toBe(id);
    expect(asEventLoop(rebuilt[0]).listening).toBe(true);
  });

  it("records an autostart problem and keeps the loop listening when unlisten fails", async () => {
    const s = await setup();
    const flag = join(s.scope.cwd, "flagdir");
    await mkdir(flag, { recursive: true });
    await s.writeSource();
    await s.writeDeclaration({ when: { path: "flagdir" }, loop: { prompt: "go" } });
    await s.runtime.attach(s.scope);
    const created = await s.eventLoops();
    expect(created).toHaveLength(1);
    s.runtime.unlisten = async () => {
      throw new Error("unlisten boom");
    };
    await rm(flag, { recursive: true });

    const report = await s.runtime.reload(s.scope);

    expect(report.ok).toBe(true);
    const after = await s.eventLoops();
    expect(after).toHaveLength(1);
    expect(asEventLoop(after[0]).listening).toBe(true);
    const source = await s.listing();
    expect(source?.autostart?.status).toBe("ok");
    if (source?.autostart?.status === "ok") {
      expect(source.autostart.met).toBe(false);
      expect(source.autostart.loopId).toBe(asEventLoop(after[0]).id);
      expect(source.autostart.problem).toContain("unlisten boom");
    }
  });
});

describe("source-defined autostartWhen (ADR-0071)", () => {
  it("does not call autostartWhen when the source has no declaration", async () => {
    const s = await setup(`export default () => ({
  id: "job",
  autostartWhen() {
    throw new Error("must not be called");
  },
  watch() {},
  stop() {},
});\n`);
    await s.writeSource();
    await s.runtime.attach(s.scope);
    expect(await s.eventLoops()).toHaveLength(0);
    expect((await s.listing())?.autostart).toBeUndefined();
    expect(s.logs.some((line) => line.includes("could not evaluate autostart condition"))).toBe(
      false,
    );
  });

  it("ands the sidecar when with autostartWhen and creates/arms on a true result", async () => {
    const key = `PI_PRETTY_TASK_AUTOSTART_WHEN_${String(Math.random()).slice(2)}`;
    process.env[key] = "1";
    envMarkers.push(key);
    const s = await setup(`export default () => ({
  id: "job",
  autostartWhen() {
    return process.env[${JSON.stringify(key)}] === "1";
  },
  watch() {},
  stop() {},
});\n`);
    await s.writeSource();
    await s.writeDeclaration({ when: { path: "missingdir" }, loop: { prompt: "go" } });
    await s.runtime.attach(s.scope);
    expect(await s.eventLoops()).toHaveLength(0);

    await s.writeDeclaration({ loop: { prompt: "go" } });
    await s.runtime.reload(s.scope);
    const loops = await s.eventLoops();
    expect(loops).toHaveLength(1);
    const task = asEventLoop(loops[0]);
    expect(task.listening).toBe(true);
    expect((await s.listing())?.autostart).toEqual({
      status: "ok",
      met: true,
      loopId: task.id,
    });
  });

  it("accepts a Promise<boolean> and re-evaluates on reload while reusing the module", async () => {
    const key = `PI_PRETTY_TASK_AUTOSTART_RELOAD_${String(Math.random()).slice(2)}`;
    process.env[key] = "1";
    envMarkers.push(key);
    const s = await setup(`export default () => ({
  id: "job",
  async autostartWhen() {
    return process.env[${JSON.stringify(key)}] === "1";
  },
  watch() {},
  stop() {},
});\n`);
    await s.writeSource();
    await s.writeDeclaration({ loop: { prompt: "go" } });
    await s.runtime.attach(s.scope);
    const created = await s.eventLoops();
    expect(created).toHaveLength(1);
    const id = asEventLoop(created[0]).id;
    expect(asEventLoop(created[0]).listening).toBe(true);

    delete process.env[key];
    const report = await s.runtime.reload(s.scope);
    expect(report.ok).toBe(true);
    const after = await s.eventLoops();
    expect(after).toHaveLength(1);
    expect(asEventLoop(after[0]).id).toBe(id);
    expect(asEventLoop(after[0]).listening).toBe(false);
    expect((await s.listing())?.autostart).toEqual({ status: "ok", met: false, loopId: id });
  });

  it("treats non-boolean, thrown and rejected conditions as unmet with a problem and log line", async () => {
    const cases: Array<[string, string]> = [
      ["nonboolean", 'return "true";'],
      ["throw", 'throw new Error("condition boom");'],
      ["reject", 'return Promise.reject(new Error("condition rejected"));'],
    ];
    for (const [label, body] of cases) {
      const s = await setup(`export default () => ({
  id: "job",
  autostartWhen() {
    ${body}
  },
  watch() {},
  stop() {},
});\n`);
      await s.writeSource();
      await s.writeDeclaration({ loop: { prompt: "go" } });
      await s.runtime.attach(s.scope);
      expect(await s.eventLoops(), label).toHaveLength(0);
      const source = await s.listing();
      expect(source?.status, label).toBe("loaded");
      expect(source?.autostart?.status, label).toBe("ok");
      if (source?.autostart?.status === "ok") {
        expect(source.autostart.met, label).toBe(false);
        expect(source.autostart.problem, label).toContain(
          "could not evaluate autostart condition for job",
        );
      }
      expect(
        s.logs.some((line) => line.includes("could not evaluate autostart condition for job")),
        label,
      ).toBe(true);
    }
  });

  it("keeps the source watchable after a condition failure", async () => {
    const s = await setup(`export default () => ({
  id: "job",
  autostartWhen() {
    throw new Error("condition boom");
  },
  watch() {},
  stop() {},
});\n`);
    await s.writeSource();
    await s.writeDeclaration({ loop: { prompt: "go" } });
    await s.runtime.attach(s.scope);
    expect((await s.listing())?.status).toBe("loaded");

    const view = await s.loops.createEvent({
      ...s.scope,
      source: "job",
      prompt: "manual",
    });
    await s.runtime.listen({ ...s.scope, id: view.task.id });
    const listening = asEventLoop(await s.loops.get(s.scope, view.task.id));
    expect(listening.listening).toBe(true);
  });

  it("evaluates autostartWhen on the base source object regardless of loop.params", async () => {
    const s = await setup(`export default (ctx) => ({
  id: "job",
  autostartWhen() {
    return ctx.params === undefined;
  },
  watch() {},
  stop() {},
});\n`);
    await s.writeSource();
    await s.writeDeclaration({ loop: { prompt: "go", params: { flag: "off" } } });
    await s.runtime.attach(s.scope);
    const loops = await s.eventLoops();
    expect(loops).toHaveLength(1);
    expect(asEventLoop(loops[0]).params).toEqual({ flag: "off" });
  });
});
