/**
 * The process arm: one background command's record.
 *
 * A process record carries the command it ran and where its output went, the pid
 * while it runs, and the exit code once it ended. The parent and fire links say who
 * started it — a chain step names its chain, and only a fire child also carries the
 * fire number (ADR-0013, ADR-0016).
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import type { TaskKindRecord } from "../base/kind.js";
import type { ProcessTask } from "../base/task.js";
import { isCount, isFiniteNumber } from "../base/validate.js";

export const processKind: TaskKindRecord = {
  kind: "process",

  decode(value, updatedAt) {
    if (typeof value.command !== "string") return undefined;
    if (typeof value.cwd !== "string") return undefined;
    if (typeof value.outputPath !== "string") return undefined;
    if (!isFiniteNumber(value.outputBytes) || value.outputBytes < 0) return undefined;
    if (value.pid !== undefined && typeof value.pid !== "number") return undefined;
    if (value.exitCode !== undefined && value.exitCode !== null) {
      if (typeof value.exitCode !== "number") return undefined;
    }
    if (value.error !== undefined && typeof value.error !== "string") return undefined;
    // A child always names its parent, and only a fire child also carries the
    // fire number: a chain step points at its chain and was never a fire
    // (ADR-0013, ADR-0016).
    if (value.fire !== undefined && value.parentId === undefined) return undefined;
    if (value.parentId !== undefined) {
      if (typeof value.parentId !== "string" || value.parentId.length === 0) return undefined;
    }
    if (value.fire !== undefined && (!isCount(value.fire) || value.fire < 1)) return undefined;
    // SAFETY: kind, cwd, pid and every other field of a ProcessTask was checked above.
    return { ...value, updatedAt } as unknown as ProcessTask;
  },

  repair(record, at) {
    if (record.kind !== "process") return record;
    if (record.status !== "running") return record;
    // A restart that ends a record is a state change like any other, so the
    // recency moves with the ending (ADR-0010).
    const interrupted: ProcessTask = {
      ...record,
      status: "interrupted",
      endedAt: at,
      updatedAt: at,
    };
    interrupted.pid = undefined;
    return interrupted;
  },
};
