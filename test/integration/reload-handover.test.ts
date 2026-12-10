/**
 * A real command crossing a real reload (ADR-0046). The unit suite proves the wiring
 * over a fake supervisor; this case proves what the user sees: `/reload` while a task
 * runs, and the command is still running afterwards, with its ending announced in the
 * session that inherited it. A fake process would only prove the fake here — the
 * handover is exactly the race between a live child and a second load.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { HandoverSlot } from "../../src/entry/handover.js";
import type { TaskHandoverOptions, TaskRuntime } from "../../src/index.js";
import { sessionTaskDirectory, taskRecordPath } from "../../src/tasks/base/runtime-state.js";
import type { Task } from "../../src/tasks/base/task.js";
import { TASK_FINISHED_CUSTOM_TYPE } from "../../src/ui/notification.js";
import { createHarness, type Turn } from "../support/extension-harness.js";
import { isAlive, killTree, makeTempDir, waitFor, writeScript } from "../support/processes.js";

const cleanup: Array<() => Promise<void>> = [];
const spawned: number[] = [];

afterEach(async () => {
  while (spawned.length > 0) await killTree(spawned.pop());
  while (cleanup.length > 0) await cleanup.pop()?.();
});

interface Details {
  readonly id: string;
  readonly status: string;
  readonly pid?: number;
}

async function onDisk(
  turn: Turn,
  id: string,
): Promise<(Task & { killReason?: string }) | undefined> {
  const path = taskRecordPath(sessionTaskDirectory(turn.cwd, turn.sessionId));
  const document = JSON.parse(await readFile(path, "utf8")) as {
    tasks: Array<Task & { killReason?: string }>;
  };
  return document.tasks.find((record) => record.id === id);
}

describe("a command running across a reload", () => {
  it("is still running after the handover, and its ending is announced once, there", async () => {
    const dir = await makeTempDir();
    cleanup.push(dir.dispose);
    // The command ends only when the test opens the gate, so the ending is decided
    // long after the reload has been decided.
    const gate = join(dir.path, "gate");
    const command = await writeScript(
      dir.path,
      "crossing.js",
      `const fs = require("node:fs");\n` +
        `const timer = setInterval(() => {\n` +
        `  if (!fs.existsSync(${JSON.stringify(gate)})) return;\n` +
        `  clearInterval(timer);\n` +
        `  console.log("crossed the reload");\n` +
        `}, 25);\n`,
    );
    const turn: Turn = { cwd: dir.path, sessionId: "session-reload-handover" };
    const slot: HandoverSlot<TaskRuntime> = new Map();
    const handover: TaskHandoverOptions = { fingerprint: "code-a", slot };

    const first = createHarness(turn, { handover });
    await first.startSession(turn);
    const started = await first.call("pretty_task_bg_run", {
      name: "crosses the reload",
      command,
    });
    const details = started.details as Details;
    if (details.pid !== undefined) spawned.push(details.pid);

    // pi's own order: the shutdown handlers run, then the old instance is invalidated,
    // then the module is evaluated again and the new instance starts the session.
    await first.shutdownSession(turn);
    const second = createHarness(turn, { handover });
    await second.startSession(turn);

    // The child never stopped: no repair wrote `interrupted` over it.
    expect((await second.call("pretty_task_bg_status", { id: details.id })).details).toMatchObject({
      id: details.id,
      status: "running",
    });

    await writeFile(gate, "");

    await waitFor("the ending on disk", async () => {
      return (await onDisk(turn, details.id))?.status === "completed";
    });
    await waitFor("the notice in the session that inherited the task", () => {
      return second.messages.length === 1;
    });

    expect(second.messages[0]?.customType).toBe(TASK_FINISHED_CUSTOM_TYPE);
    // The instance that left is invalidated by pi; a notice from it would throw, and
    // nothing awaits a notice.
    expect(first.messages).toEqual([]);
    expect(first.problems).toEqual([]);
  });

  it("ends a task that asked not to cross, and the next load never claims it", async () => {
    const dir = await makeTempDir();
    cleanup.push(dir.dispose);
    const command = await writeScript(dir.path, "endless.js", `setInterval(() => {}, 1000);\n`);
    const turn: Turn = { cwd: dir.path, sessionId: "session-reload-detach" };
    const slot: HandoverSlot<TaskRuntime> = new Map();
    const handover: TaskHandoverOptions = { fingerprint: "code-a", slot };

    const first = createHarness(turn, { handover });
    await first.startSession(turn);
    const started = await first.call("pretty_task_bg_run", {
      name: "mutates the world",
      command,
      onReload: "detach",
    });
    const details = started.details as Details;
    if (details.pid !== undefined) spawned.push(details.pid);

    await first.shutdownSession(turn);

    // The record ends at the reload itself, naming the reload, and the tree is gone
    // before anything is parked.
    const record = await onDisk(turn, details.id);
    expect(record?.status).toBe("killed");
    expect(record?.killReason).toBe("shutdown");
    expect(record?.error).toContain("reload");
    if (details.pid !== undefined) {
      const pid = details.pid;
      await waitFor("the tree to be gone", () => !isAlive(pid));
    }

    const second = createHarness(turn, { handover });
    await second.startSession(turn);

    // The arriving load reads the ending, not a task to supervise: no claim, no
    // notice, no repair writing over the record.
    expect((await second.call("pretty_task_bg_status", { id: details.id })).details).toMatchObject({
      id: details.id,
      status: "killed",
    });
    expect(second.messages).toEqual([]);
    expect(second.problems).toEqual([]);
  });
});
