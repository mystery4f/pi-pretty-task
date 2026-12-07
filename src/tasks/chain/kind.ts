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
import type { ChainTask } from "../base/task.js";
import { isCount } from "../base/validate.js";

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
   * The steps still `waiting` behind the cursor are `stopped`, the same word a
   * user's stop leaves on them: they will never be started. Steps that already
   * ran keep their own endings.
   */
  settle(records, at) {
    const chains = records.filter(
      (record): record is ChainTask => record.kind === "chain" && record.status === "running",
    );
    if (chains.length === 0) return [...records];

    const byId = new Map(records.map((record) => [record.id, record]));
    for (const chain of chains) {
      chain.status = "interrupted";
      chain.endedAt = at;
      chain.updatedAt = at;
      for (const id of chain.steps) {
        const step = byId.get(id);
        if (step === undefined || step.kind !== "process" || step.status !== "waiting") continue;
        step.status = "stopped";
        step.updatedAt = at;
      }
    }
    return [...byId.values()];
  },
};
