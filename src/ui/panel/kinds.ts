/**
 * The panel's answer sheets by kind, and the lookups its renderers make over them.
 * This is the one module that imports every kind, so a per-kind module never has to
 * import another one — and the table is exhaustive, so a new kind is a compile
 * error here until its sheet exists.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { visibleWidth } from "@earendil-works/pi-tui";
import { formatAge, formatDuration } from "../../tasks/base/format.js";
import type { Task, TaskKind } from "../../tasks/base/task.js";
import type { KindWord, TaskKindPage } from "./kind.js";
import { chainPage } from "./kinds/chain.js";
import { cmdLoopPage, eventLoopPage, promptLoopPage } from "./kinds/loop.js";
import { processPage } from "./kinds/process.js";
import type { PanelTaskView } from "./model.js";

export const PAGE_KINDS: Readonly<Record<TaskKind, TaskKindPage>> = {
  process: processPage,
  "prompt-loop": promptLoopPage,
  "cmd-loop": cmdLoopPage,
  chain: chainPage,
  "event-loop": eventLoopPage,
};

/** The word a row prints for its kind, and a search can type. */
export function kindWord(kind: TaskKind): KindWord {
  return PAGE_KINDS[kind].word;
}

/** The exit column, as the kind spells it. */
export function exitText(task: Task): string {
  return PAGE_KINDS[task.kind].exit(task);
}

/** The marks riding beside the status word, in the order the row prints them. */
export function badgeWords(task: Task): readonly string[] {
  return PAGE_KINDS[task.kind].badges(task);
}

/**
 * The numbers on the right of a row. Another session's row is here to be read, not
 * managed: the tag that names its session already costs the row width, so its
 * numbers are the runtime and the age, and the runtime alone still fits a narrow
 * terminal (ticket #27). A row whose numbers do not fit drops them rather than
 * crossing the border (ticket #34).
 */
export function rightText(
  row: PanelTaskView,
  now: number,
  room = Number.POSITIVE_INFINITY,
  foreign = false,
): string {
  if (foreign) {
    const elapsed = formatDuration(row.elapsedMs);
    const age = ` · ${formatAge(Math.max(0, now - row.task.updatedAt))} ago`;
    const candidates = [`${elapsed}${age}`, elapsed];
    return candidates.find((candidate) => visibleWidth(candidate) <= room) ?? "";
  }
  return PAGE_KINDS[row.task.kind].numbers(row, now, room);
}
