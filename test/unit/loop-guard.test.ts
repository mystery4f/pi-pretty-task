/**
 * The optional gate on a prompt loop's fire (ADR-0033): a refused fire is recorded,
 * takes no fire number, never wakes the session, and the streak clears on the first
 * fire that passes.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { PromptLoopTask } from "../../src/tasks/base/task.js";
import { TaskSessions } from "../../src/tasks/base/task-sessions.js";
import type { LoopFire } from "../../src/tasks/loop/loop-tasks.js";
import { LoopTasks } from "../../src/tasks/loop/loop-tasks.js";
import { makeTempDir } from "../support/processes.js";

const directories: Array<{ dispose(): Promise<void> }> = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => directory.dispose()));
});

async function setup() {
  const directory = await makeTempDir();
  directories.push(directory);
  let now = Date.UTC(2026, 0, 1, 9, 0, 0);
  const sessions = new TaskSessions({ now: () => now });
  const fires: LoopFire[] = [];
  const loops = new LoopTasks({
    sessions,
    now: () => now,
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

describe("a prompt loop's guard", () => {
  it("records a refusal without firing and keeps the fire count", async () => {
    const task = await setup();
    const created = await task.loops.create({
      ...task.scope,
      schedule: "10m",
      prompt: "check the queue",
      guard: { path: ".pi/ready" },
    });

    // Recorded absolute: the record outlives the turn that made it.
    expect((created.task as PromptLoopTask).guard).toEqual({
      path: resolve(task.directory.path, ".pi/ready"),
    });

    task.advance(600_000);
    expect(await task.loops.pump(task.now)).toEqual([]);

    const first = recordOf(await task.loops.get(task.scope, created.task.id));
    expect(first).toMatchObject({ fires: 0, consecutiveRefusals: 1 });
    expect(first.lastGuardRefusal?.reason).toMatch(/does not exist/);
    // The slot is consumed, so the next look is one schedule away, not immediate.
    expect(first.nextFireAt).toBe(task.now + 600_000);

    task.advance(600_000);
    await task.loops.pump(task.now);
    const second = recordOf(await task.loops.get(task.scope, created.task.id));
    expect(second).toMatchObject({ fires: 0, consecutiveRefusals: 2 });
  });

  it("fires once the gate opens and clears the streak", async () => {
    const task = await setup();
    const created = await task.loops.create({
      ...task.scope,
      schedule: "10m",
      prompt: "check the queue",
      guard: { path: "ready" },
    });

    task.advance(600_000);
    await task.loops.pump(task.now);
    await writeFile(resolve(task.directory.path, "ready"), "go\n", "utf8");

    task.advance(600_000);
    const fired = await task.loops.pump(task.now);
    expect(fired).toHaveLength(1);
    expect(task.fires).toHaveLength(1);

    const record = recordOf(await task.loops.get(task.scope, created.task.id));
    expect(record.fires).toBe(1);
    expect(record.consecutiveRefusals).toBeUndefined();
    expect(record.lastGuardRefusal).toBeUndefined();
  });

  it("refuses a guard on a command loop", async () => {
    const task = await setup();
    await expect(
      task.loops.create({
        ...task.scope,
        schedule: "1m",
        command: "true",
        guard: { path: "ready" },
      }),
    ).rejects.toThrow(/Invalid guard for a command loop/);
  });

  it("refuses a blank guard path", async () => {
    const task = await setup();
    await expect(
      task.loops.create({ ...task.scope, schedule: "1m", prompt: "go", guard: { path: "  " } }),
    ).rejects.toThrow(/Invalid guard path/);
  });

  it("replaces the gate and starts the streak over", async () => {
    const task = await setup();
    const created = await task.loops.create({
      ...task.scope,
      schedule: "10m",
      prompt: "go",
      guard: { path: "first" },
    });
    task.advance(600_000);
    await task.loops.pump(task.now);

    const replaced = await task.loops.update({
      ...task.scope,
      id: created.task.id,
      guard: { path: "second" },
    });
    expect(replaced?.outcome).toBe("guarded");
    if (replaced === undefined) throw new Error("expected the update to apply");
    const gate = recordOf(replaced.view).guard;
    expect(gate).toEqual({ path: resolve(task.directory.path, "second") });
    expect(recordOf(replaced.view).consecutiveRefusals).toBeUndefined();
  });

  it("removes the gate with off", async () => {
    const task = await setup();
    const created = await task.loops.create({
      ...task.scope,
      schedule: "10m",
      prompt: "go",
      guard: { path: "ready" },
    });
    task.advance(600_000);
    await task.loops.pump(task.now);

    const removed = await task.loops.update({ ...task.scope, id: created.task.id, guard: "off" });
    expect(removed?.outcome).toBe("unguarded");
    if (removed === undefined) throw new Error("expected the update to apply");
    expect(recordOf(removed.view).guard).toBeUndefined();
    expect(recordOf(removed.view).consecutiveRefusals).toBeUndefined();

    // No gate means every due fire wakes the session again.
    task.advance(600_000);
    expect(await task.loops.pump(task.now)).toHaveLength(1);
  });
});
