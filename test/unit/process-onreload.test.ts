/**
 * The reload switch on a background task: what the record keeps, and what a reload
 * does to a task that asked not to survive one.
 *
 * The processes here are fakes; the subject is the record and `endForReload`, never
 * a spawn.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { afterEach, describe, expect, it } from "vitest";
import type { TaskScope } from "../../src/tasks/base/runtime-state.js";
import { TaskSessions } from "../../src/tasks/base/task-sessions.js";
import { ProcessTasks } from "../../src/tasks/process/process-tasks.js";
import { fakeSupervisor } from "../support/fake-supervisor.js";
import { makeTempDir } from "../support/processes.js";

const cleanup: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanup.length > 0) await cleanup.pop()?.();
});

async function makeStore() {
  const dir = await makeTempDir();
  cleanup.push(dir.dispose);
  const sessions = new TaskSessions();
  const supervisor = fakeSupervisor();
  const tasks = new ProcessTasks({ sessions, supervise: supervisor.supervise });
  const scope: TaskScope = { cwd: dir.path, sessionId: "session-reload" };
  return { dir, supervisor, scope, tasks };
}

describe("the reload switch", () => {
  it("keeps detach on the record and writes nothing for the default", async () => {
    const { tasks, scope } = await makeStore();

    const detached = await tasks.start({ ...scope, command: "node mutate.js", onReload: "detach" });
    expect(detached.onReload).toBe("detach");

    const ordinary = await tasks.start({ ...scope, command: "node build.js" });
    expect(ordinary.onReload).toBeUndefined();
  });

  it("ends a task that asked not to cross a reload", async () => {
    const { supervisor, scope, tasks } = await makeStore();
    const view = await tasks.start({ ...scope, command: "node mutate.js", onReload: "detach" });

    await tasks.endForReload();

    expect(supervisor.processes[0]?.stops).toBe(1);
    const ended = await tasks.get(scope, view.id);
    expect(ended?.task.status).toBe("killed");
    expect(ended?.task.killReason).toBe("shutdown");
    expect(ended?.task.error).toContain("reload");
  });

  it("leaves a task that said nothing running", async () => {
    const { supervisor, scope, tasks } = await makeStore();
    const view = await tasks.start({ ...scope, command: "node build.js" });

    await tasks.endForReload();

    expect(supervisor.processes[0]?.stops).toBe(0);
    const kept = await tasks.get(scope, view.id);
    expect(kept?.task.status).toBe("running");
  });

  it("says on the record when the tree survived the stop", async () => {
    const { supervisor, scope, tasks } = await makeStore();
    const view = await tasks.start({ ...scope, command: "node mutate.js", onReload: "detach" });
    const fake = supervisor.processes[0];
    if (fake === undefined) throw new Error("the fake process was not started");
    fake.survive = true;

    await tasks.endForReload();

    const kept = await tasks.get(scope, view.id);
    expect(kept?.task.error).toContain("survived");
  });
});
