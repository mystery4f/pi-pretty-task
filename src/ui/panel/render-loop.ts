/**
 * The prompt-loop detail page: schedule facts, then the iterations the loop produced, newest first.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { truncateToWidth } from "@earendil-works/pi-tui";
import { formatClockTime, formatDuration } from "../../tasks/base/format.js";
import { guardText } from "../../tasks/base/task.js";
import { STATUS_COLOUR } from "../status-colour.js";
import { failureStreak, firesText, iterationLine, iterationsText, nextFireText } from "./format.js";
import { LIST_VISIBLE_ROWS, type PanelTaskView } from "./model.js";
import {
  block,
  detailRows,
  field,
  fitFields,
  promptBlock,
  sessionField,
  updatedText,
} from "./render-parts.js";
import type { PanelView } from "./view.js";

/** A loop detail: schedule facts, then the iterations it produced, newest first. */
export function renderLoopDetail(panel: PanelView, row: PanelTaskView, width: number): string[] {
  const theme = panel.theme;
  const task = row.task;
  // The dispatcher only picks this renderer for its own kind.
  if (task.kind !== "prompt-loop") return [];
  const colour = STATUS_COLOUR[task.status];
  const streak = failureStreak(task);
  // A prompt loop's fire can fail once the provider gives up on its turn, and the
  // streak it leaves explains why the next fire is later than the expression says.
  // The count, the time and the error sit with the schedule facts and never rewrite
  // them, exactly as a command loop's page draws the same run (ADR-0017, ticket #50).
  // The message is coloured as the failure it is, not as the loop's own status.
  // `Failed at`, not `Last failure`: the label column is LABEL_WIDTH wide *with* its
  // colon and `field` pads the label to exactly that, so a twelve-character label
  // loses its colon and its value glues onto a chopped word (model.ts:37). The
  // command loop's `Wake on failure` already ships that clipping; not fixed here.
  const failureFacts: string[] = [
    ...(streak > 0 ? field(panel, "Failures", `${String(streak)} in a row`) : []),
    ...(task.lastFailureAt === undefined
      ? []
      : field(panel, "Failed at", updatedText(panel, task.lastFailureAt))),
    ...(task.lastError === undefined
      ? []
      : block(panel, "Last error", theme.fg(STATUS_COLOUR.failed, task.lastError))),
  ];
  // A closed gate is neither a failure nor an idle loop, so it draws beside the
  // failure streak rather than inside it: the schedule is fine and the gate is
  // what stopped the fire (ADR-0033).
  const refusals = task.consecutiveRefusals ?? 0;
  const guardFacts: string[] = [
    ...(task.guard === undefined ? [] : field(panel, "Guard", guardText(task.guard))),
    ...(refusals > 0 ? field(panel, "Refused", `${String(refusals)} in a row`) : []),
    ...(task.lastGuardRefusal === undefined
      ? []
      : block(panel, "Guard says", theme.fg("warning", task.lastGuardRefusal.reason))),
  ];
  const groups: string[][] = [
    field(panel, "Status", theme.fg(colour, task.status)),
    field(panel, "Kind", task.kind),
    sessionField(panel, row),
    field(panel, "Runtime", formatDuration(row.elapsedMs)),
    field(panel, "Updated", updatedText(panel, task.updatedAt)),
    field(panel, "Schedule", task.schedule),
    field(panel, "Fires", firesText(task)),
    field(panel, "Next fire", nextFireText(task, row, streak > 0)),
    field(
      panel,
      "Last fire",
      task.lastFireAt === undefined ? "—" : formatClockTime(task.lastFireAt),
    ),
    failureFacts,
    guardFacts,
    task.expiresAt === undefined ? [] : field(panel, "Expires", formatClockTime(task.expiresAt)),
    task.endedAt === undefined ? [] : field(panel, "Ended", formatClockTime(task.endedAt)),
    task.error === undefined ? [] : block(panel, "Error", theme.fg(colour, task.error)),
    promptBlock(panel, task.promptWarning),
  ];

  const notice = panel.notice === undefined ? 0 : 1;
  const budget = detailRows(panel.renderHeight, 2 + notice, LIST_VISIBLE_ROWS, 2);
  const listRows = budget.window;
  const body = fitFields(panel, groups, budget.fields);
  body.push("", theme.fg("muted", iterationsText(task)));

  // What is scrolled out is said on two lines, so the list gives them up rather
  // than drawing past the pane.
  const rows = Math.max(1, listRows - 2);
  const newestFirst = [...task.iterations].toReversed();
  if (newestFirst.length === 0) {
    body.push(theme.fg("muted", "  no iteration recorded yet"));
  } else {
    const selected = panel.currentIteration(task);
    const top = Math.min(Math.max(0, panel.iterationTop), Math.max(0, newestFirst.length - rows));
    const visible = newestFirst.slice(top, top + rows);
    if (top > 0) body.push(theme.fg("muted", `  … ${String(top)} newer above`));
    for (const iteration of visible) {
      const marker = iteration.fire === selected?.fire ? theme.fg("accent", "›") : " ";
      // The row's mark depends on the fires before it, so the whole record is
      // handed over rather than a number the renderer would have to derive.
      const text = iterationLine(iteration, task.iterations);
      body.push(`${marker} ${truncateToWidth(text, Math.max(1, width - 4), "…", false)}`);
    }
    const below = newestFirst.length - top - visible.length;
    if (below > 0) body.push(theme.fg("muted", `  … ${String(below)} older below`));
  }

  if (panel.notice !== undefined) body.push(theme.fg("warning", `  ${panel.notice}`));
  return panel.frame(
    `loop: ${task.name}`,
    `${task.id} · ${task.status} · ${task.schedule}`,
    body,
    "↑/↓ select · Enter iteration · ← list · k stop · alt+q close",
    width,
  );
}
