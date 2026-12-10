/**
 * Ending a record, written once for every kind: `endRecord` and `reopenRecord`.
 *
 * These cases pin the sentence the kinds used to copy by hand — status, `endedAt`
 * and `updatedAt` move together, a loop drops its next fire, an ended record is
 * never ended again — so a kind that wires the module in cannot drift from the rest.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { describe, expect, it } from "vitest";
import type { EndedStatus } from "../../src/tasks/base/lifecycle.js";
import { endRecord, reopenRecord } from "../../src/tasks/base/lifecycle.js";
import type {
  ChainTask,
  CmdLoopTask,
  ProcessTask,
  PromptLoopTask,
  Task,
} from "../../src/tasks/base/task.js";

const created = Date.parse("2026-01-01T00:00:00.000Z");

function processTask(): ProcessTask {
  return {
    kind: "process",
    id: "bg-aaaaa",
    name: "build",
    command: "npm run build",
    cwd: "/tmp",
    outputPath: "/tmp/out.log",
    status: "running",
    createdAt: created,
    updatedAt: created,
    outputBytes: 0,
  };
}

function promptLoop(): PromptLoopTask {
  return {
    kind: "prompt-loop",
    id: "lp-bbbbb",
    name: "watch",
    status: "running",
    createdAt: created,
    updatedAt: created,
    schedule: "10m",
    fires: 0,
    nextFireAt: created + 600_000,
    prompt: "check the build",
    iterations: [],
  };
}

function cmdLoop(): CmdLoopTask {
  return {
    kind: "cmd-loop",
    id: "lc-ccccc",
    name: "tick",
    status: "running",
    createdAt: created,
    updatedAt: created,
    schedule: "10m",
    fires: 0,
    nextFireAt: created + 600_000,
    command: "date",
    fireHistory: [],
  };
}

function chain(): ChainTask {
  return {
    kind: "chain",
    id: "ch-ddddd",
    name: "pipeline",
    status: "running",
    createdAt: created,
    updatedAt: created,
    steps: ["bg-eeeee", "bg-fffff"],
    cursor: 0,
  };
}

const openRecords: [string, () => Task][] = [
  ["process", processTask],
  ["prompt-loop", promptLoop],
  ["cmd-loop", cmdLoop],
  ["chain", chain],
];

const loops: [string, () => PromptLoopTask | CmdLoopTask][] = [
  ["prompt-loop", promptLoop],
  ["cmd-loop", cmdLoop],
];

const endings: EndedStatus[] = [
  "completed",
  "failed",
  "killed",
  "interrupted",
  "stopped",
  "skipped",
];

describe("endRecord", () => {
  describe.each(openRecords)("on a %s record", (_kind, open) => {
    it.each(endings)("ends %s with the same two instants and nothing else", (status) => {
      const task = open();
      // A loop's next fire goes with its ending (pinned below); all else stays put.
      const after = open();
      if (after.kind === "prompt-loop" || after.kind === "cmd-loop") after.nextFireAt = undefined;
      expect(endRecord(task, created + 2_000, status)).toBe(true);
      expect(task).toEqual({
        ...after,
        status,
        endedAt: created + 2_000,
        updatedAt: created + 2_000,
      });
    });
  });

  it("leaves an ended record alone and answers false", () => {
    const task = processTask();
    expect(endRecord(task, created + 2_000, "killed")).toBe(true);
    const ended = { ...task };
    expect(endRecord(task, created + 9_000, "completed", "a late exit")).toBe(false);
    expect(task).toEqual(ended);
  });

  it.each(loops)("drops a %s's next fire", (_kind, open) => {
    const task = open();
    expect(task.nextFireAt).toBe(created + 600_000);
    endRecord(task, created + 2_000, "completed");
    expect(task.nextFireAt).toBeUndefined();
  });

  it("writes the error only when one is given", () => {
    const explained = processTask();
    endRecord(explained, created + 2_000, "failed", "exited with code 1");
    expect(explained.error).toBe("exited with code 1");

    // Clearing a stale note is the killer's call, not the ending's.
    const unexplained = processTask();
    unexplained.error = "could not be stopped";
    endRecord(unexplained, created + 2_000, "killed");
    expect(unexplained).toEqual({
      ...processTask(),
      status: "killed",
      error: "could not be stopped",
      endedAt: created + 2_000,
      updatedAt: created + 2_000,
    });
  });
});

describe("reopenRecord", () => {
  it("puts an ended chain back to running and clears exactly what the ending wrote", () => {
    const task = chain();
    endRecord(task, created + 2_000, "completed");
    task.steps.push("bg-ggggg");
    reopenRecord(task, created + 5_000);
    expect(task).toEqual({
      ...chain(),
      steps: ["bg-eeeee", "bg-fffff", "bg-ggggg"],
      updatedAt: created + 5_000,
    });
  });

  it("takes the error the ending wrote away with the ending", () => {
    const task = chain();
    endRecord(task, created + 2_000, "failed", "a step failed");
    reopenRecord(task, created + 5_000);
    expect(task).toEqual({ ...chain(), updatedAt: created + 5_000 });
  });
});
