/**
 * The chain arm: a queue of process tasks run one after another.
 *
 * A chain holds ids, never copies: each step is a record of its own, so the step's
 * own ending is the one place that says how it went. That is also why a chain is
 * the only kind with a settle pass — its ending depends on the records it points
 * at, which a per-record hook cannot see (ADR-0013).
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import type { TaskKindRecord } from "../base/kind.js";
import { type EndedStatus, endRecord } from "../base/lifecycle.js";
import type { ChainTask, Task } from "../base/task.js";
import { isCount } from "../base/validate.js";

/**
 * Tell every step that never got its turn how the chain's ending leaves it: `skipped`
 * behind a failure, `stopped` behind any other ending (ADR-0013), at the instant the
 * chain ended. A running chain's queue is left alone — every step still has its turn
 * coming — and a step that already ran keeps its own ending. Answers how many steps
 * were told.
 */
export function settleMissedTurns(
  chain: ChainTask,
  records: ReadonlyMap<string, Task>,
  at: number,
): number {
  if (chain.status === "running") return 0;
  const failed = chain.status === "failed";
  const status: EndedStatus = failed ? "skipped" : "stopped";
  const reason = failed
    ? `parent ${chain.id} did not succeed: ${chain.error ?? "a step failed"}`
    : undefined;
  let told = 0;
  for (const id of chain.steps) {
    const step = records.get(id);
    if (step === undefined || step.kind !== "process" || step.status !== "waiting") continue;
    if (endRecord(step, at, status, reason)) told += 1;
  }
  return told;
}

export const chainKind: TaskKindRecord = {
  kind: "chain",

  decode(value, updatedAt) {
    if (!Array.isArray(value.steps)) return undefined;
    const steps: string[] = [];
    for (const step of value.steps) {
      // Ids only: a step is a record of its own, never a copy inside the chain.
      if (typeof step !== "string" || step.length === 0) return undefined;
      steps.push(step);
    }
    // The cursor names a slot in the queue: steps.length means the queue ran out.
    if (!isCount(value.cursor) || value.cursor > steps.length) return undefined;
    if (value.error !== undefined && typeof value.error !== "string") return undefined;
    // SAFETY: every step was checked to be an id, and the cursor was bounded by the count.
    return {
      ...value,
      kind: "chain",
      updatedAt,
      steps,
      cursor: value.cursor,
    } as unknown as ChainTask;
  },

  // A chain is settled after every record has been visited (see `settle`), because
  // its ending depends on the steps it holds.
  repair(record) {
    return record;
  },

  /**
   * A chain left running at load ends `interrupted`. The step it had started is
   * already `interrupted` — its process died with the old pi process — so the
   * queue can never move on, and pretending it is still running would leave a
   * reader waiting for a turn nothing will take (ADR-0013).
   *
   * The steps still `waiting` are `stopped` at that same instant, the way a user's
   * stop leaves them: they will never be started. Steps that already ran keep their
   * own endings.
   */
  settle(records, at) {
    const chains = records.filter(
      (record): record is ChainTask => record.kind === "chain" && record.status === "running",
    );
    if (chains.length === 0) return [...records];

    const byId = new Map(records.map((record) => [record.id, record]));
    for (const chain of chains) {
      endRecord(chain, at, "interrupted");
      settleMissedTurns(chain, byId, at);
    }
    return [...byId.values()];
  },
};
