/**
 * Ending a record, written once for every kind: `endRecord` and `reopenRecord`, plus the
 * pass that tells a chain's steps how the chain ended, `settleMissedTurns`.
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
import { settleMissedTurns } from "../../src/tasks/chain/kind.js";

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

describe("settleMissedTurns", () => {
  const at = created + 5_000;

  const endedBy: [string, EndedStatus][] = [
    ["a user's stop", "killed"],
    ["a restart", "interrupted"],
  ];

  /** A chain whose cursor sits on a step that never started. */
  function pipeline(): ChainTask {
    return { ...chain(), steps: ["bg-eeeee", "bg-fffff", "bg-ggggg"], cursor: 1 };
  }

  /** The queue under test: one step that ran and failed, two that never got their turn. */
  function queue(): Map<string, Task> {
    const ran: ProcessTask = {
      ...processTask(),
      id: "bg-eeeee",
      parentId: "ch-ddddd",
      exitCode: 1,
    };
    endRecord(ran, created + 1_000, "failed", "exited with code 1");
    const waiting = (id: string): ProcessTask => ({
      ...processTask(),
      id,
      parentId: "ch-ddddd",
      status: "waiting",
    });
    return new Map([
      ["bg-eeeee", ran],
      ["bg-fffff", waiting("bg-fffff")],
      ["bg-ggggg", waiting("bg-ggggg")],
    ]);
  }

  /** What a step looks like once it was told how the chain ended. */
  const told = (id: string, status: EndedStatus, error?: string): ProcessTask => ({
    ...processTask(),
    id,
    parentId: "ch-ddddd",
    status,
    endedAt: at,
    updatedAt: at,
    ...(error === undefined ? {} : { error }),
  });

  it("skips what never ran behind a failed chain, naming the queue and why it ended", () => {
    const records = queue();
    const failed = pipeline();
    endRecord(failed, at - 1, "failed", "step bg-eeeee exited with code 1");

    expect(settleMissedTurns(failed, records, at)).toBe(2);
    const reason = "parent ch-ddddd did not succeed: step bg-eeeee exited with code 1";
    expect(records.get("bg-fffff")).toEqual(told("bg-fffff", "skipped", reason));
    expect(records.get("bg-ggggg")).toEqual(told("bg-ggggg", "skipped", reason));
    expect(records.get("bg-eeeee")).toEqual(queue().get("bg-eeeee"));
  });

  it("calls the failure `a step failed` when the chain does not say more", () => {
    const records = queue();
    const failed = pipeline();
    endRecord(failed, at - 1, "failed");

    expect(settleMissedTurns(failed, records, at)).toBe(2);
    expect(records.get("bg-fffff")).toEqual(
      told("bg-fffff", "skipped", "parent ch-ddddd did not succeed: a step failed"),
    );
  });

  it.each(endedBy)("stops what never ran behind a chain ended by %s", (_ending, status) => {
    const records = queue();
    const ended = pipeline();
    endRecord(ended, at - 1, status);

    expect(settleMissedTurns(ended, records, at)).toBe(2);
    expect(records.get("bg-fffff")).toEqual(told("bg-fffff", "stopped"));
    expect(records.get("bg-ggggg")).toEqual(told("bg-ggggg", "stopped"));
    expect(records.get("bg-eeeee")).toEqual(queue().get("bg-eeeee"));
  });

  it("leaves a running chain's queue alone: every step still has its turn coming", () => {
    const records = queue();

    expect(settleMissedTurns(pipeline(), records, at)).toBe(0);
    expect([...records.values()]).toEqual([...queue().values()]);
  });
});
