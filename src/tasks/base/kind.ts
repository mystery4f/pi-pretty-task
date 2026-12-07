/**
 * What one kind of task knows, on the record side.
 *
 * Every arm of the `Task` union — a process, a prompt loop, a command loop, a chain —
 * decodes its own fields, repairs what a restart left running, and (the chain)
 * settles the records whose ending depends on another record. The store keeps the
 * checks all kinds share and the file itself; everything specific to one kind lives
 * in that kind's module, and `src/tasks/kinds.ts` is the one table naming them all
 * (ADR-0041).
 *
 * A module is total over `Task`: it answers for its own kind and hands any other
 * record back unchanged, which is what lets the table be keyed by `kind` alone.
 * The panel side of the same idea is `TaskKindPage` in `src/ui/panel/kind.ts`, kept
 * separate because a record module must not reach into the TUI.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import type { Task, TaskKind } from "./task.js";

export interface TaskKindRecord {
  /** The arm this module answers for; the table is keyed by it. */
  readonly kind: TaskKind;
  /**
   * One record of this kind, or `undefined` when it is corruption. `value` has
   * already passed every check shared by all kinds, and `updatedAt` is the recency
   * the shared checks resolved — a record from before the field existed takes its
   * own `createdAt`.
   */
  decode(value: Record<string, unknown>, updatedAt: number): Task | undefined;
  /**
   * What a restart leaves of a record that still said `running`: the process is
   * gone, so nothing will end it. The same record comes back when there is nothing
   * to end.
   */
  repair(record: Task, at: number): Task;
  /**
   * The second pass, run once after every record was repaired, for an ending that
   * depends on other records — a chain is `interrupted` because its steps are.
   * Omitted when a kind has no such ending.
   */
  settle?(records: readonly Task[], at: number): Task[];
}
