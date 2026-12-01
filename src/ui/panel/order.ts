/**
 * The two orders a page's rows can take, plus the fire a detail opens on. Both
 * comparators are pure: the panel owns the rows, these only say which comes
 * first.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { Task } from "../../tasks/base/task.js";
import type { PanelTaskView } from "./model.js";
import type { RowMatch } from "./query.js";

/**
 * Most recently changed first, not most recently created: a task that just ended
 * or just fired is what the reader wants, while a long job that only grew would
 * otherwise sink under every fresh row (ADR-0010).
 */
export function mostRecentlyChangedFirst(left: PanelTaskView, right: PanelTaskView): number {
  return right.task.updatedAt - left.task.updatedAt;
}

/**
 * Best query match first; rows that match equally keep the recency order, so a
 * search never scrambles the work it ranks the same.
 */
export function bestMatchFirst(
  scores: ReadonlyMap<PanelTaskView, RowMatch>,
): (left: PanelTaskView, right: PanelTaskView) => number {
  return (left, right) => {
    const byMatch = (scores.get(right)?.score ?? 0) - (scores.get(left)?.score ?? 0);
    return byMatch !== 0 ? byMatch : mostRecentlyChangedFirst(left, right);
  };
}

/** The newest fire a loop has recorded; a process has none, so its detail opens on the tail. */
export function newestFire(task: Task | undefined): number | undefined {
  if (task?.kind === "prompt-loop") return task.iterations.at(-1)?.fire;
  if (task?.kind === "cmd-loop") return task.fireHistory.at(-1)?.fire;
  return undefined;
}
