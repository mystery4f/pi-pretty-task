/**
 * How a record ends, and how that ending is taken back.
 *
 * Ending a Task is one sentence every kind says the same way: the status becomes one
 * of the six ending words, and `endedAt` and `updatedAt` move to the same instant
 * (ADR-0010). Why a record ended — the exit code, the kill, the step that failed —
 * stays with its kind; this module only writes the ending down, once, where every
 * kind reaches it.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import type { TaskBase, TaskStatus } from "./task.js";

/** The six statuses a record can end on; every other status means it is still open. */
export type EndedStatus = Extract<
  TaskStatus,
  "completed" | "failed" | "killed" | "interrupted" | "stopped" | "skipped"
>;

/**
 * The part of a record an ending touches: the fields it writes, and the kind, because
 * a loop's ending also drops its next fire. Every Task has them, and so does the
 * `LoopBase` the loop store holds before it knows which kind of loop it is.
 */
export type EndingRecord = Pick<TaskBase, "kind" | "status" | "endedAt" | "updatedAt" | "error"> & {
  nextFireAt?: number;
};

/**
 * End a record in place, and say whether this call is the one that ended it.
 *
 * An ended record is left exactly as the first ending left it: a late exit, a second
 * stop or a repair that runs twice cannot overwrite it. Why the record ended is the
 * caller's to decide — the error is written only when the caller has one.
 */
export function endRecord(
  task: EndingRecord,
  at: number,
  status: EndedStatus,
  error?: string,
): boolean {
  if (task.endedAt !== undefined) return false;
  task.status = status;
  task.endedAt = at;
  task.updatedAt = at;
  // A finished loop has no next fire: the field is absent while paused or finished.
  if (task.kind === "prompt-loop" || task.kind === "cmd-loop") task.nextFireAt = undefined;
  if (error !== undefined) task.error = error;
  return true;
}

/**
 * Take an ending back: the record is `running` again and what `endRecord` wrote —
 * the ending instant and the error — is gone. The one caller is a finished chain that
 * gets a step appended.
 */
export function reopenRecord(task: EndingRecord, at: number): void {
  task.status = "running";
  task.endedAt = undefined;
  task.error = undefined;
  task.updatedAt = at;
}
