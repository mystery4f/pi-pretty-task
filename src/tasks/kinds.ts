/**
 * The one table that names every kind of task.
 *
 * Adding an arm to the `Task` union is a compile error here until its module is
 * registered: the union has no runtime list, so this table *is* the list
 * (ADR-0041). Everything that needs per-kind knowledge asks the table instead of
 * switching on `kind` — the record side here, the panel side in
 * `src/ui/panel/kind.ts`.
 *
 * This is also the only module allowed to import every kind module: a kind module
 * that imported the table back would close a cycle.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import type { TaskKindRecord } from "./base/kind.js";
import type { TaskKind } from "./base/task.js";
import { chainKind } from "./chain/kind.js";
import { cmdLoopKind, eventLoopKind, promptLoopKind } from "./loop/kind.js";
import { processKind } from "./process/kind.js";

export const TASK_KINDS: Readonly<Record<TaskKind, TaskKindRecord>> = {
  process: processKind,
  "prompt-loop": promptLoopKind,
  "cmd-loop": cmdLoopKind,
  chain: chainKind,
  "event-loop": eventLoopKind,
};

/** The module that answers for a `kind` read from a file, or nothing for a word no arm uses. */
export function kindFor(kind: unknown): TaskKindRecord | undefined {
  if (typeof kind !== "string" || !Object.hasOwn(TASK_KINDS, kind)) return undefined;
  return TASK_KINDS[kind as TaskKind];
}
