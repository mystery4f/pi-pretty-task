/**
 * The handover, wired into the extension (ADR-0046): a load that leaves on `/reload`
 * parks its stores, and the load that arrives in the same session takes them over
 * before it loads anything from disk. What the cases here prove is the seam a user
 * feels — a task that was running is still running, its ending is announced once and
 * in the right session, and the step of a chain still advances.
 *
 * The processes are fake on purpose: the subject is the wiring, not the supervisor.
 * A real child crossing a real reload is `test/integration/reload-handover.test.ts`.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { readFile } from "node:fs/promises";
import { afterEach, describe, expect, it } from "vitest";
import type { HandoverSlot } from "../../src/entry/handover.js";
import type { TaskHandoverOptions, TaskRuntime } from "../../src/index.js";
import { sessionTaskDirectory, taskRecordPath } from "../../src/tasks/base/runtime-state.js";
import type { Task } from "../../src/tasks/base/task.js";
import { TASK_FINISHED_CUSTOM_TYPE } from "../../src/ui/notification.js";
import { createHarness, type Harness, type Turn } from "../support/extension-harness.js";
import { type FakeSupervisor, fakeSupervisor } from "../support/fake-supervisor.js";
import { makeTempDir, waitFor } from "../support/processes.js";

const cleanup: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanup.length > 0) await cleanup.pop()?.();
});

interface Details {
  readonly id: string;
  readonly status: string;
  readonly chainId?: string;
}

/** One session, one supervisor, one slot: two harnesses over them are two loads. */
interface Fixture {
  readonly turn: Turn;
  readonly supervisor: FakeSupervisor;
  readonly slot: HandoverSlot<TaskRuntime>;
  readonly handover: TaskHandoverOptions;
  /** A load of this code: started, and its tools callable. */
  load(): Promise<Harness>;
}

async function fixture(sessionId: string): Promise<Fixture> {
  const dir = await makeTempDir();
  cleanup.push(dir.dispose);
  const turn: Turn = { cwd: dir.path, sessionId };
  const supervisor = fakeSupervisor();
  const slot: HandoverSlot<TaskRuntime> = new Map();
  const handover: TaskHandoverOptions = { fingerprint: "code-a", slot };
  return {
    turn,
    supervisor,
    slot,
    handover,
    async load() {
      const harness = createHarness(turn, { supervise: supervisor.supervise, handover });
      await harness.startSession(turn);
      return harness;
    },
  };
}

/** The record as the file holds it: the only witness the two loads share. */
async function onDisk(turn: Turn, id: string): Promise<Task | undefined> {
  const path = taskRecordPath(sessionTaskDirectory(turn.cwd, turn.sessionId));
  const document = JSON.parse(await readFile(path, "utf8")) as { tasks: Task[] };
  return document.tasks.find((record) => record.id === id);
}

async function status(harness: Harness, id: string): Promise<string | undefined> {
  const result = await harness.call("pretty_task_bg_status", { id });
  return (result.details as Details | undefined)?.status;
}

describe("a runtime handed from the load that left to the load that arrived", () => {
  it("keeps a running task running, and lets its ending be announced there", async () => {
    const fixtured = await fixture("session-handover");
    const first = await fixtured.load();
    const started = await first.call("pretty_task_bg_run", {
      command: "sleep 30",
      name: "long",
    });
    const id = (started.details as Details).id;

    await first.shutdownSession(fixtured.turn);
    const second = await fixtured.load();

    // Taken over, not repaired: had the new load started from the file, this record
    // would read `interrupted`, the way a crash leaves it.
    expect(await status(second, id)).toBe("running");

    fixtured.supervisor.processes[0]?.end(0);
    await waitForDisk(fixtured.turn, id, "completed");

    expect(second.messages.map((message) => message.customType)).toEqual([
      TASK_FINISHED_CUSTOM_TYPE,
    ]);
    // The load that left is invalidated by pi: it may not speak, and it must not try.
    expect(first.messages).toEqual([]);
    expect(first.problems).toEqual([]);
  });

  it("moves a chain on under the load that arrived", async () => {
    const fixtured = await fixture("session-handover-chain");
    const first = await fixtured.load();
    const started = await first.call("pretty_task_bg_run", {
      command: "sleep 30",
      name: "first",
    });
    const step = await first.call("pretty_task_bg_run", {
      command: "sleep 30",
      name: "second",
      after: (started.details as Details).id,
    });
    const chainId = (step.details as Details).chainId;
    if (chainId === undefined) throw new Error("the queued step named no chain");

    await first.shutdownSession(fixtured.turn);
    await fixtured.load();

    fixtured.supervisor.processes[0]?.end(0);
    // The queue reads the ending through the process store it was handed, so the
    // step starts under the new load even though the old one supervised the first.
    await waitForProcessCount(fixtured.supervisor, 2);
    fixtured.supervisor.processes[1]?.end(0);
    await waitForDisk(fixtured.turn, chainId, "completed");

    expect(await onDisk(fixtured.turn, chainId)).toMatchObject({ cursor: 2 });
  });

  it("keeps a notice that lands while nothing owns the session, and sends it on arrival", async () => {
    const fixtured = await fixture("session-handover-window");
    const first = await fixtured.load();
    const started = await first.call("pretty_task_bg_run", {
      command: "sleep 30",
      name: "ends in the window",
    });
    const id = (started.details as Details).id;

    await first.shutdownSession(fixtured.turn);
    // The window: the runtime is parked and nobody has claimed it yet.
    fixtured.supervisor.processes[0]?.end(0);
    await waitForDisk(fixtured.turn, id, "completed");
    expect(fixtured.slot.size).toBe(1);

    const second = await fixtured.load();

    expect(second.messages.map((message) => message.customType)).toEqual([
      TASK_FINISHED_CUSTOM_TYPE,
    ]);
    expect(second.messages[0]?.content).toContain("ends in the window");
    expect(fixtured.slot.size).toBe(0);
  });

  it("lets go of a runtime its own code did not build, and repairs what is on disk", async () => {
    const fixtured = await fixture("session-handover-other-code");
    const first = await fixtured.load();
    const started = await first.call("pretty_task_bg_run", {
      command: "sleep 30",
      name: "old code",
    });
    const id = (started.details as Details).id;

    await first.shutdownSession(fixtured.turn);
    const second = createHarness(fixtured.turn, {
      supervise: fixtured.supervisor.supervise,
      handover: { fingerprint: "code-b", slot: fixtured.slot },
    });
    await second.startSession(fixtured.turn);

    // Edited files are a new runtime: the old one is let go of, and the file is the
    // only truth left, so a task that was running is repaired the way a crash's is.
    expect(await status(second, id)).toBe("interrupted");

    // The store that was let go of ends nothing any more, even when its process does.
    fixtured.supervisor.processes[0]?.end(0);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(await status(second, id)).toBe("interrupted");
    expect((await onDisk(fixtured.turn, id))?.endedAt).toBeUndefined();
  });

  it("parks nothing when the session is quit rather than reloaded", async () => {
    const fixtured = await fixture("session-handover-quit");
    const first = await fixtured.load();
    const started = await first.call("pretty_task_bg_run", {
      command: "sleep 30",
      name: "quit",
    });
    const id = (started.details as Details).id;

    await first.emit({ type: "session_shutdown", reason: "quit" }, fixtured.turn);
    expect(fixtured.slot.size).toBe(0);

    const second = await fixtured.load();
    expect(await status(second, id)).toBe("interrupted");
  });
});

async function waitForDisk(turn: Turn, id: string, status: string): Promise<void> {
  await waitFor(`the record ${id} to read ${status} on disk`, async () => {
    return (await onDisk(turn, id))?.status === status;
  });
}

async function waitForProcessCount(supervisor: FakeSupervisor, count: number): Promise<void> {
  await waitFor(
    `${String(count)} supervised commands`,
    () => supervisor.processes.length === count,
  );
}
