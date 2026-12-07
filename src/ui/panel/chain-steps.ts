/**
 * A chain step as the panel names it: the record an id points at, and the queue's
 * place word. Both read the panel's rows and nothing else, and they live here — not
 * in the list renderer — because a chain's detail page needs them too, and the
 * detail renderers must not import the list they fall back to.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { ChainTask, Task } from "../../tasks/base/task.js";
import type { PanelView } from "./view.js";

/** The record a chain step id names, or undefined while its record is missing. */
export function stepRecord(panel: PanelView, id: string): Task | undefined {
  // Both stores are searched: a chain `o` brought in still has to name its steps,
  // and those records live in the session that owns it (ticket #27).
  return [...panel.allRows, ...panel.otherRows].find((row) => row.task.id === id)?.task;
}

/** Which step a chain is on, in words a reader does not have to decode a cursor for. */
export function chainPlace(_panel: PanelView, task: ChainTask): string {
  if (task.steps.length === 0) return "no step queued";
  if (task.cursor >= task.steps.length)
    return `${String(task.steps.length)} of ${String(task.steps.length)} done`;
  return `step ${String(task.cursor + 1)} of ${String(task.steps.length)}`;
}
