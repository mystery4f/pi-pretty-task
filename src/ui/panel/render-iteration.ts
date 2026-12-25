/**
 * The iteration detail page: the tool calls one turn made, oldest first; the call's command stands out from its result.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { formatClockTime, formatDuration } from "../../tasks/base/format.js";
import { type IterationCall, iterationVerdict } from "../../tasks/loop/iteration.js";
import { STATUS_COLOUR } from "../status-colour.js";
import {
  CALL_COLOUR,
  callsHeading,
  callsText,
  callTopFor,
  ITERATION_COLOUR,
  isCommandCall,
  retryText,
  singleLine,
} from "./format.js";
import { renderList } from "./list.js";
import { renderLoopDetail } from "./render-loop.js";
import { detailRows, field, fitFields } from "./render-parts.js";
import type { PanelView } from "./view.js";

/** An iteration detail: the tool calls that turn made, oldest first; `←` goes back. */
export function renderIterationDetail(panel: PanelView, width: number): string[] {
  const theme = panel.theme;
  const row = panel.detailRow();
  if (row === undefined || row.task.kind !== "prompt-loop") return renderList(panel, width);
  const task = row.task;
  const iteration = panel.currentIteration(task);
  if (iteration === undefined) return renderLoopDetail(panel, row, width);

  const groups: string[][] = [
    // The word is the turn's verdict, not its lifecycle: a turn the provider gave
    // up on closed `completed` and reads `failed` here (ticket #53).
    field(
      panel,
      "Status",
      theme.fg(ITERATION_COLOUR[iterationVerdict(iteration)], iterationVerdict(iteration)),
    ),
    field(panel, "Started", formatClockTime(iteration.startedAt)),
    // What the turn spent on a provider that was failing, whether it is still
    // doing so or has since finished (ticket #47).
    iteration.retry === undefined
      ? []
      : field(panel, "Retry", theme.fg("warning", retryText(iteration.retry))),
    iteration.endedAt === undefined
      ? []
      : field(panel, "Took", formatDuration(iteration.endedAt - iteration.startedAt)),
    field(panel, "Calls", callsText(iteration)),
  ];

  // The calls are why this page exists: they keep the room the pane gives them,
  // and the two header fields give theirs up first.
  const notice = panel.notice === undefined ? 0 : 1;
  const budget = detailRows(panel.renderHeight, 2 + notice);
  const callRows = budget.window;
  const body = fitFields(panel, groups, budget.fields);
  const top = callTopFor(iteration, panel.callTop, callRows);
  // A call's error takes a line of its own, so the window fills call by call and
  // says what it could not show instead of drawing past the pane.
  const drawn: string[] = [];
  let shown = 0;
  for (const [offset, call] of iteration.calls.slice(top).entries()) {
    const errorLine =
      call.error === undefined ? [] : [theme.fg(STATUS_COLOUR.failed, `     error: ${call.error}`)];
    if (drawn.length + 1 + errorLine.length > callRows) break;
    drawn.push(callLine(panel, call, top + offset, width - 4), ...errorLine);
    shown += 1;
  }
  body.push(
    "",
    theme.fg("muted", callsHeading(iteration, panel.callTop, Math.max(1, drawn.length))),
  );
  if (iteration.calls.length === 0) {
    body.push(theme.fg("muted", "  no tool call in this turn"));
  }
  body.push(...drawn);
  const leftOut = iteration.calls.length - top - shown;
  // The cap drops the oldest calls first; say so where they would have been.
  if (leftOut > 0) {
    body.push(
      theme.fg(
        STATUS_COLOUR.interrupted,
        `  … ${String(leftOut)} more call${leftOut === 1 ? "" : "s"} not shown`,
      ),
    );
  } else if (iteration.droppedCalls > 0) {
    body.push(
      theme.fg(
        STATUS_COLOUR.interrupted,
        `  … +${String(iteration.droppedCalls)} earlier calls dropped`,
      ),
    );
  }

  if (panel.notice !== undefined) body.push(theme.fg("warning", `  ${panel.notice}`));
  return panel.frame(
    `fire ${String(iteration.fire)}`,
    `${task.name} · ${task.id} · ${iterationVerdict(iteration)}`,
    body,
    "↑/↓ scroll · ← loop · k stop · alt+q close",
    width,
  );
}

/** One call row: its subject (a command stands out), then its result or error. */
export function callLine(
  panel: PanelView,
  call: IterationCall,
  index: number,
  width: number,
): string {
  const theme = panel.theme;
  const prefix = ` ${String(index + 1).padStart(2)}. ${call.tool}  `;
  const duration = call.durationMs === undefined ? "" : ` ${formatDuration(call.durationMs)}`;
  const status = `  ${call.status}${duration}`;
  const room = Math.max(1, width - prefix.length - status.length);
  const subject = singleLine(call.subject, room);
  let body = subject;
  if (subject.length > 0 && isCommandCall(call)) body = theme.fg("accent", subject);
  return `${prefix}${body}${theme.fg(CALL_COLOUR[call.status], status)}`;
}
