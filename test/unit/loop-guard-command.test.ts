/**
 * The command gate on a prompt loop's fire (ADR-0035): the exit code decides, a
 * passing run's output travels with the wake, and the gates of one pump are checked
 * together rather than one after another.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { access, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import { sessionTaskDirectory } from "../../src/tasks/base/runtime-state.js";
import type { PromptLoopTask } from "../../src/tasks/base/task.js";
import { TaskSessions } from "../../src/tasks/base/task-sessions.js";
import type { LoopFire } from "../../src/tasks/loop/loop-tasks.js";
import { LoopTasks } from "../../src/tasks/loop/loop-tasks.js";
import type {
  ProcessExit,
  RunningProcess,
  StartProcessOptions,
  StopResult,
} from "../../src/tasks/process/supervisor.js";
import { makeTempDir } from "../support/processes.js";

const directories: Array<{ dispose(): Promise<void> }> = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => directory.dispose()));
});

const STOPPED: StopResult = { outcome: "stopped", tookMs: 0, graceMs: 0 };

function exited(exitCode: number | null): ProcessExit {
  return { exitCode, signal: null };
}

function processFor(exit: Promise<ProcessExit>): RunningProcess {
  return {
    pid: undefined,
    exit,
    bytesWritten: () => 0,
    stop: () => Promise.resolve(STOPPED),
    signalled: () => false,
    hasExited: () => false,
  };
}

/** A supervisor stand-in: every run is recorded, and `answer` decides how it ends. */
function gateKeeper(answer: (run: StartProcessOptions) => Promise<ProcessExit>) {
  const runs: StartProcessOptions[] = [];
  const supervise = (run: StartProcessOptions): RunningProcess => {
    runs.push(run);
    return processFor(answer(run));
  };
  return { runs, supervise };
}

async function setup(supervise: (run: StartProcessOptions) => RunningProcess) {
  const directory = await makeTempDir();
  directories.push(directory);
  let now = Date.UTC(2026, 0, 1, 9, 0, 0);
  const sessions = new TaskSessions({ now: () => now });
  const fires: LoopFire[] = [];
  const loops = new LoopTasks({
    sessions,
    now: () => now,
    supervise,
    onFire: (fire) => {
      fires.push(fire);
    },
    onCommandFire: async () => ({ taskId: "bg-fire" }),
  });
  const scope = { cwd: directory.path, sessionId: "session-1" };
  return {
    directory,
    scope,
    loops,
    fires,
    advance(ms: number) {
      now += ms;
    },
    get now() {
      return now;
    },
  };
}

/** The record behind a view, narrowed to the prompt loop these cases create. */
function recordOf(view: Awaited<ReturnType<LoopTasks["get"]>>): PromptLoopTask {
  if (view === undefined) throw new Error("expected the loop to still exist");
  if (view.task.kind !== "prompt-loop") throw new Error("expected a prompt loop");
  return view.task;
}

describe("a command gate", () => {
  it("fires on a notify code and carries what the command printed", async () => {
    const gate = gateKeeper(async (run) => {
      await writeFile(run.outputPath, "3 new commits\n", "utf8");
      return exited(1);
    });
    const task = await setup(gate.supervise);
    const created = await task.loops.create({
      ...task.scope,
      schedule: "10m",
      prompt: "handle the commits",
      guard: { command: "check.sh", notifyExitCodes: [1] },
    });

    expect(recordOf(created).guard).toEqual({ command: "check.sh", notifyExitCodes: [1] });
    // The command runs where a task of this session would run.
    expect(gate.runs).toHaveLength(0);

    task.advance(600_000);
    const fired = await task.loops.pump(task.now);

    expect(fired).toHaveLength(1);
    expect(gate.runs[0]?.cwd).toBe(sessionTaskDirectory(task.directory.path, "session-1"));
    expect(task.fires[0]?.prompt).toBe(
      "handle the commits\n\nWhat the guard command printed before this fire:\n3 new commits",
    );
    expect(recordOf(await task.loops.get(task.scope, created.task.id)).fires).toBe(1);
  });

  it("refuses a fire when the code is not one of them", async () => {
    const gate = gateKeeper(async () => exited(0));
    const task = await setup(gate.supervise);
    const created = await task.loops.create({
      ...task.scope,
      schedule: "10m",
      prompt: "go",
      guard: { command: "check.sh", notifyExitCodes: [1] },
    });

    task.advance(600_000);
    expect(await task.loops.pump(task.now)).toEqual([]);

    const record = recordOf(await task.loops.get(task.scope, created.task.id));
    expect(record).toMatchObject({ fires: 0, consecutiveRefusals: 1 });
    expect(record.lastGuardRefusal?.reason).toMatch(/exited 0/);
  });

  it("refuses a fire when the command outruns its timeout", async () => {
    const gate = gateKeeper(() => new Promise<ProcessExit>(() => undefined));
    const task = await setup(gate.supervise);
    const created = await task.loops.create({
      ...task.scope,
      schedule: "10m",
      prompt: "go",
      guard: { command: "check.sh", notifyExitCodes: [1], timeoutSeconds: 1 },
    });

    task.advance(600_000);
    expect(await task.loops.pump(task.now)).toEqual([]);

    const record = recordOf(await task.loops.get(task.scope, created.task.id));
    expect(record.lastGuardRefusal?.reason).toMatch(/was stopped after 1s/);
  });

  it("checks the gates of one pump together, not one after another", async () => {
    // Each run waits for the other to have started: a serial walk would leave both
    // waiting and the case would fail on its timeout instead of passing.
    let started = 0;
    let releaseBoth: () => void = () => undefined;
    const both = new Promise<void>((resolve) => {
      releaseBoth = resolve;
    });
    const supervise = (): RunningProcess => {
      started += 1;
      if (started === 2) releaseBoth();
      return processFor(both.then(() => exited(1)));
    };
    const task = await setup(supervise);
    for (const name of ["first", "second"]) {
      await task.loops.create({
        ...task.scope,
        schedule: "10m",
        prompt: name,
        guard: { command: "check.sh", notifyExitCodes: [1] },
      });
    }

    task.advance(600_000);
    const fired = await task.loops.pump(task.now);

    expect(started).toBe(2);
    expect(fired).toHaveLength(2);
  });

  it("refuses both shapes at once and a command without codes", async () => {
    const gate = gateKeeper(async () => exited(1));
    const task = await setup(gate.supervise);

    await expect(
      task.loops.create({
        ...task.scope,
        schedule: "1m",
        prompt: "go",
        guard: { path: "ready", command: "check.sh", notifyExitCodes: [1] },
      }),
    ).rejects.toThrow(/give a path or a command, never both/);

    await expect(
      task.loops.create({
        ...task.scope,
        schedule: "1m",
        prompt: "go",
        guard: { command: "check.sh" },
      }),
    ).rejects.toThrow(/Invalid guard notifyExitCodes/);

    expect(gate.runs).toHaveLength(0);
  });

  it("deletes the guard log with the loop", async () => {
    const gate = gateKeeper(async () => exited(0));
    const task = await setup(gate.supervise);
    const created = await task.loops.create({
      ...task.scope,
      schedule: "10m",
      prompt: "go",
      guard: { command: "check.sh", notifyExitCodes: [1] },
    });

    task.advance(600_000);
    await task.loops.pump(task.now);

    const log = join(
      sessionTaskDirectory(task.directory.path, "session-1"),
      `${created.task.id}.guard.log`,
    );
    await expect(access(log)).resolves.toBeUndefined();

    await task.loops.delete(task.scope, created.task.id);
    await expect(access(log)).rejects.toThrow();
  });
});
