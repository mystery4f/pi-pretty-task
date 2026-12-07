/**
 * The field checks every stored record shares.
 *
 * A record is read back from a file this process wrote, so a read is a decoder, not
 * a cast. Each arm of the `Task` union checks its own fields in its own kind module
 * (`src/tasks/kinds.ts` is the table of them); what lives here is what all four arms
 * agree on. They sit beside the interface rather than inside the store because the
 * store imports the table: a kind module importing the store would close a cycle.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import type { TaskStatus } from "./task.js";

const TASK_STATUSES: readonly TaskStatus[] = [
  // The three a chain's steps reach without ever running (ADR-0013).
  "waiting",
  "stopped",
  "skipped",
  "running",
  "paused",
  "completed",
  "failed",
  "killed",
  "interrupted",
];

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isStatus(value: unknown): value is TaskStatus {
  return TASK_STATUSES.some((status) => status === value);
}

/** A non-negative whole number, the shape every counter in a loop record has. */
export function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}
