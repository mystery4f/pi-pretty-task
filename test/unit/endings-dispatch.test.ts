/**
 * The dispatch that decides what an ending means (ticket #72) and the one shape a
 * fire's ending takes (ticket #74). The fakes below answer only what the dispatch
 * reads, so a branch that starts depending on more of the view fails here first.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { describe, expect, it, vi } from "vitest";
import { dispatchEnding, fireResultOf } from "../../src/entry/endings.js";
import type { ChainTasks } from "../../src/tasks/chain/chain-tasks.js";
import type { CompletedFire, LoopTasks } from "../../src/tasks/loop/loop-tasks.js";
import type { ProcessTaskView } from "../../src/tasks/process/process-tasks.js";

function viewOf(patch: Record<string, unknown> = {}): ProcessTaskView {
  return {
    elapsedMs: 12,
    outputBytes: 34,
    task: {
      id: "bg-child",
      name: "loop #3",
      status: "failed",
      outputPath: "/tmp/child.log",
      outputBytes: 34,
      exitCode: 2,
      ...patch,
    },
  } as unknown as ProcessTaskView;
}

function dispatch(fire: CompletedFire | undefined = undefined, awaited = false) {
  const advance = vi.fn(async () => undefined);
  const completeFire = vi.fn(async () => fire);
  const notice = vi.fn();
  const finished = vi.fn();
  const statusLine = vi.fn();
  const report = vi.fn();
  const emit = vi.fn();
  const options = {
    events: { emit } as never,
    chains: { advance } as unknown as ChainTasks,
    loops: { completeFire } as unknown as LoopTasks,
    notice,
    terminal: { finished },
    statusLine,
    report,
    now: () => 1_000,
  };
  return { options, advance, completeFire, notice, finished, statusLine, report, emit, awaited };
}

const completed: CompletedFire = {
  loop: {
    id: "loop-1",
    name: "build",
    command: "npm run build",
    wakeOnFailure: true,
  } as CompletedFire["loop"],
  fire: { fire: 3, at: 900, outcome: "failed", exitCode: 2 },
  failed: true,
  signalled: false,
  raised: false,
};

describe("the ending dispatch", () => {
  it("maps a fire's child onto the ending its history keeps", () => {
    const result = fireResultOf(
      viewOf({ parentId: "loop-1", fire: 3, endedAt: 990, error: "cap reached" }),
    );
    expect(result).toEqual({
      parentId: "loop-1",
      taskId: "bg-child",
      fire: 3,
      status: "failed",
      outputPath: "/tmp/child.log",
      killReason: undefined,
      ending: {
        exitCode: 2,
        outputBytes: 34,
        durationMs: 12,
        error: "cap reached",
        endedAt: 990,
      },
    });
  });

  it("has no fire result for a task that is not a fire's child", () => {
    expect(fireResultOf(viewOf())).toBeUndefined();
  });

  it("sends a chain step to the queue, not to a loop", async () => {
    const d = dispatch();
    dispatchEnding(d.options, viewOf({ parentId: "chain-1" }), false);
    await Promise.resolve();

    expect(d.advance).toHaveBeenCalledTimes(1);
    expect(d.completeFire).not.toHaveBeenCalled();
    expect(d.report).not.toHaveBeenCalled();
    expect(d.finished).toHaveBeenCalledWith("loop #3", "failed");
    expect(d.statusLine).toHaveBeenCalledTimes(1);
  });

  it("closes a fire with the child's own ending", async () => {
    const d = dispatch(completed);
    dispatchEnding(d.options, viewOf({ parentId: "loop-1", fire: 3 }), false);
    await Promise.resolve();

    expect(d.completeFire).toHaveBeenCalledWith(
      expect.objectContaining({
        parentId: "loop-1",
        taskId: "bg-child",
        fire: 3,
        ending: expect.objectContaining({ exitCode: 2, durationMs: 12, outputBytes: 34 }),
      }),
    );
    // Whether the loop then speaks is the harness's business (release-message and
    // reload-handover cover it); here the pin is that the child's own ending is
    // what the loop receives, field for field.
  });

  it("wakes nobody for an ending a blocking call already answered", () => {
    const d = dispatch(undefined, true);
    dispatchEnding(d.options, viewOf(), true);

    expect(d.notice).not.toHaveBeenCalled();
    expect(d.finished).toHaveBeenCalledTimes(1);
  });

  it("says nothing for a task a reload detached", () => {
    const d = dispatch();
    dispatchEnding(d.options, viewOf({ status: "killed", killReason: "shutdown" }), false);

    expect(d.notice).not.toHaveBeenCalled();
    expect(d.finished).toHaveBeenCalledTimes(1);
  });
});
