/**
 * A step appended while its chain is ending.
 *
 * `enqueue` reads the chain once, and the pass that marks the steps which lost their
 * turn runs from the ending step's own finish. When the second lands inside the first,
 * that pass had no step to mark, and the appended step stayed `waiting` forever — the
 * failure windows-latest reported on CI run 46604858101. The seam is made deterministic
 * here by ending the failing step from inside `queueStep`, between the read and the
 * append, which is exactly where the two interleave.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { afterEach, describe, expect, it } from "vitest";
import type { TaskScope } from "../../src/tasks/base/runtime-state.js";
import { TaskSessions } from "../../src/tasks/base/task-sessions.js";
import { ChainTasks } from "../../src/tasks/chain/chain-tasks.js";
import { ProcessTasks, type ProcessTaskView } from "../../src/tasks/process/process-tasks.js";
import { fakeSupervisor } from "../support/fake-supervisor.js";
import { makeTempDir, waitFor } from "../support/processes.js";

const cleanup: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanup.length > 0) await cleanup.pop()?.();
});

/** The two stores as the extension wires them, over one fake supervisor. */
function makeStores() {
  const sessions = new TaskSessions();
  const supervisor = fakeSupervisor();
  const processes: ProcessTasks = new ProcessTasks({
    sessions,
    supervise: supervisor.supervise,
    onFinish: (view: ProcessTaskView) => {
      void chainTasks.advance(view);
    },
  });
  const chainTasks = new ChainTasks({
    sessions,
    processes: () => processes,
    onFinish: () => {},
  });
  return { sessions, processes, chainTasks, supervisor };
}

describe("a step appended while its chain is ending", () => {
  it("is skipped with the reason instead of waiting forever", async () => {
    const dir = await makeTempDir();
    cleanup.push(dir.dispose);
    const stores = makeStores();
    const scope: TaskScope = { cwd: dir.path, sessionId: "session-append-race" };

    const long = await stores.processes.start({
      ...scope,
      command: "sleep 30",
      name: "long",
    });
    const behind = await stores.chainTasks.enqueue(scope, long.id, {
      command: "sleep 30",
      name: "behind",
    });
    const chain = behind.chain;
    expect(chain.steps).toHaveLength(2);

    // The failing step ends from inside this call, so `end` marks what the chain held
    // before the new step is pushed — the window the CI failure came from.
    const queueStep = stores.processes.queueStep.bind(stores.processes);
    let injected = false;
    stores.processes.queueStep = async (input) => {
      const queued = await queueStep(input);
      if (!injected) {
        injected = true;
        stores.supervisor.processes[0]?.end(1);
        await waitFor("the chain to fail", async () => {
          const session = await stores.sessions.session(scope);
          return session.tasks.get(chain.id)?.status === "failed";
        });
      }
      return queued;
    };

    const late = await stores.chainTasks.enqueue(scope, long.id, {
      command: "sleep 30",
      name: "late",
    });

    expect(injected).toBe(true);
    expect(late.step.status).toBe("skipped");
    const session = await stores.sessions.session(scope);
    const record = session.tasks.get(late.step.id);
    expect(record?.error).toContain(`parent ${chain.id} did not succeed`);
  });
});
