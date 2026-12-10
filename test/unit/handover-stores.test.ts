/**
 * What letting go and taking over mean for the stores a reload hands over
 * (ADR-0046). A released hub saves nothing; a released process store ends
 * nothing, announces nothing and starts nothing. A load that takes over the
 * stores of the one it replaced sees the same records and the same running
 * processes, and the store left behind answers to it from then on.
 *
 * Every case runs over a fake supervisor: what is proven is bookkeeping.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { TaskScope } from "../../src/tasks/base/runtime-state.js";
import type { Task } from "../../src/tasks/base/task.js";
import { TaskSessions } from "../../src/tasks/base/task-sessions.js";
import { parseTaskFile } from "../../src/tasks/base/task-store.js";
import { ChainTasks } from "../../src/tasks/chain/chain-tasks.js";
import { ProcessTasks, type ProcessTaskView } from "../../src/tasks/process/process-tasks.js";
import { type FakeSupervisor, fakeSupervisor } from "../support/fake-supervisor.js";
import { makeTempDir, waitFor } from "../support/processes.js";

const cleanup: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanup.length > 0) await cleanup.pop()?.();
});

/** One load's stores over a supervisor it may share with the load that replaces it. */
function makeLoad(supervisor: FakeSupervisor) {
  const sessions = new TaskSessions();
  const endings: ProcessTaskView[] = [];
  const processes: ProcessTasks = new ProcessTasks({
    sessions,
    supervise: supervisor.supervise,
    onFinish: (view) => load.finish(view),
  });
  const chainTasks = new ChainTasks({ sessions, processes: () => processes, onFinish: () => {} });
  /** What one ended process task reaches this load as. */
  const load = {
    sessions,
    processes,
    chainTasks,
    endings,
    finish(view: ProcessTaskView): void {
      endings.push(view);
      void chainTasks.advance(view);
    },
  };
  return load;
}

/**
 * What a load finds on disk, read the way the file says it: a load repairs what it
 * reads, and what is proven here is what the file still says.
 */
async function savedRecords(directory: string): Promise<Task[]> {
  return parseTaskFile(await readFile(join(directory, "tasks.json"), "utf8")) ?? [];
}

describe("a load letting go of its stores", () => {
  it("saves nothing through a released hub, where it saved before", async () => {
    const dir = await makeTempDir();
    cleanup.push(dir.dispose);
    const scope: TaskScope = { cwd: dir.path, sessionId: "session-release-hub" };
    const load = makeLoad(fakeSupervisor());
    const task = await load.processes.start({ ...scope, command: "sleep 30", name: "long" });
    const session = await load.sessions.session(scope);
    const directory = session.directory;

    task.error = "written while the hub was open";
    await load.sessions.persist(session);
    const before = await savedRecords(directory);
    expect(before.find((record) => record.id === task.id)?.error).toBe(
      "written while the hub was open",
    );

    load.sessions.release();
    task.error = "written after the release";
    await load.sessions.persist(session);

    expect((await savedRecords(directory)).find((record) => record.id === task.id)?.error).toBe(
      "written while the hub was open",
    );
  });

  it("ends nothing, announces nothing and starts nothing through a released process store", async () => {
    const dir = await makeTempDir();
    cleanup.push(dir.dispose);
    const scope: TaskScope = { cwd: dir.path, sessionId: "session-release-store" };
    const supervisor = fakeSupervisor();
    const load = makeLoad(supervisor);
    const task = await load.processes.start({ ...scope, command: "sleep 30", name: "long" });
    const session = await load.sessions.session(scope);
    const directory = session.directory;

    load.processes.release();
    supervisor.processes[0]?.end(0);
    await load.processes.start({ ...scope, command: "sleep 30", name: "later" });
    // The exit's hooks and the save are microtasks; this only gives them room to run.
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(load.endings).toEqual([]);
    expect(supervisor.processes).toHaveLength(1);
    expect((await load.processes.get(scope, task.id))?.task.status).toBe("running");
    expect((await savedRecords(directory)).find((record) => record.id === task.id)?.status).toBe(
      "running",
    );
  });
});

describe("a load taking over the stores of the one it replaced", () => {
  /** The second load sees what the first one still holds; the first one answers to it. */
  function replace(first: ReturnType<typeof makeLoad>, second: ReturnType<typeof makeLoad>) {
    second.sessions.takeOver(first.sessions);
    second.processes.takeOver(first.processes);
    first.processes.rebind(second.finish);
  }

  it("ends a process the other load started, once, and tells the load that arrived", async () => {
    const dir = await makeTempDir();
    cleanup.push(dir.dispose);
    const scope: TaskScope = { cwd: dir.path, sessionId: "session-take-over" };
    const supervisor = fakeSupervisor();
    const first = makeLoad(supervisor);
    const long = await first.processes.start({ ...scope, command: "sleep 30", name: "long" });
    const second = makeLoad(supervisor);
    replace(first, second);
    const session = await second.sessions.session(scope);
    const directory = session.directory;

    supervisor.processes[0]?.end(0);
    await waitFor("the ended task to reach the second load", () => second.endings.length === 1);

    expect(first.endings).toEqual([]);
    expect(second.endings.map((view) => view.task.id)).toEqual([long.id]);
    expect((await second.processes.get(scope, long.id))?.task.status).toBe("completed");
    expect((await savedRecords(directory)).find((record) => record.id === long.id)?.status).toBe(
      "completed",
    );
  });

  it("moves a chain on under the load that arrived", async () => {
    const dir = await makeTempDir();
    cleanup.push(dir.dispose);
    const scope: TaskScope = { cwd: dir.path, sessionId: "session-take-over-chain" };
    const supervisor = fakeSupervisor();
    const first = makeLoad(supervisor);
    const long = await first.processes.start({ ...scope, command: "sleep 30", name: "long" });
    const behind = await first.chainTasks.enqueue(scope, long.id, {
      command: "sleep 30",
      name: "behind",
    });
    const second = makeLoad(supervisor);
    replace(first, second);
    const session = await second.sessions.session(scope);
    const directory = session.directory;

    supervisor.processes[0]?.end(0);
    await waitFor(
      "the step behind to start under the second load",
      () => supervisor.processes.length === 2,
    );
    expect(second.endings.map((view) => view.task.id)).toEqual([long.id]);

    supervisor.processes[1]?.end(0);
    // The ending is announced before the chain is moved on, so the chain is what
    // is waited for, not the second announcement.
    await waitFor(
      "the chain to finish under the second load",
      async () =>
        (await second.chainTasks.get(scope, behind.chain.id))?.task.status === "completed",
    );
    expect(second.endings.map((view) => view.task.id)).toEqual([long.id, behind.step.id]);
    expect((await second.chainTasks.get(scope, behind.chain.id))?.task.status).toBe("completed");
    const saved = await savedRecords(directory);
    expect(saved.find((record) => record.id === long.id)?.status).toBe("completed");
    expect(saved.find((record) => record.id === behind.step.id)?.status).toBe("completed");
    expect(first.endings).toEqual([]);
  });

  it("stops a process the other load started, and the record says who asked", async () => {
    const dir = await makeTempDir();
    cleanup.push(dir.dispose);
    const scope: TaskScope = { cwd: dir.path, sessionId: "session-take-over-stop" };
    const supervisor = fakeSupervisor();
    const first = makeLoad(supervisor);
    const long = await first.processes.start({ ...scope, command: "sleep 30", name: "long" });
    const second = makeLoad(supervisor);
    replace(first, second);

    await second.processes.stop(scope, long.id);
    await waitFor("the stopped task to end", () => second.endings.length === 1);

    const task = (await second.processes.get(scope, long.id))?.task;
    expect(task?.status).toBe("killed");
    expect(task?.kind === "process" && task.killReason).toBe("user");
    expect(first.endings).toEqual([]);
  });
});
