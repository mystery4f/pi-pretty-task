/**
 * The chain detail page: the queue in run order, one line per step with the status, the duration and the exit code it ended with.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { truncateToWidth } from "@earendil-works/pi-tui";
import { formatClockTime, formatDuration } from "../../tasks/base/format.js";
import { STATUS_COLOUR } from "../status-colour.js";
import { chainPlace, stepRecord } from "./chain-steps.js";
import { STEP_MARK, stepColour } from "./format.js";
import { pad } from "./keys.js";
import { LIST_VISIBLE_ROWS, type PanelTaskView } from "./model.js";
import { block, detailRows, field, fitFields, sessionField, updatedText } from "./render-parts.js";
import type { PanelView } from "./view.js";

/**
 * A chain detail: the queue in run order, one line per step with the status, the
 * duration and the exit code it ended with. The step at the cursor is marked, so
 * the list says what is running now and what never got its turn (ADR-0012).
 */
export function renderChainDetail(panel: PanelView, row: PanelTaskView, width: number): string[] {
  const theme = panel.theme;
  const task = row.task;
  // The dispatcher only picks this renderer for its own kind.
  if (task.kind !== "chain") return [];
  const colour = STATUS_COLOUR[task.status];
  const done = task.steps.filter((id) => stepRecord(panel, id)?.status === "completed").length;
  const groups: string[][] = [
    field(panel, "Name", theme.fg("accent", task.name)),
    field(panel, "ID", theme.fg("accent", task.id)),
    sessionField(panel, row),
    field(panel, "Status", theme.fg(colour, task.status)),
    field(panel, "Runtime", formatDuration(row.elapsedMs)),
    field(panel, "Updated", updatedText(panel, task.updatedAt)),
    field(
      panel,
      "Steps",
      `${String(done)} of ${String(task.steps.length)} done · ${chainPlace(panel, task)}`,
    ),
    task.endedAt === undefined ? [] : field(panel, "Ended", formatClockTime(task.endedAt)),
    task.killReason === undefined ? [] : field(panel, "Kill reason", task.killReason),
    task.error === undefined ? [] : block(panel, "Error", theme.fg(colour, task.error)),
  ];

  // The steps get what the pane leaves once the fields and the keys are paid
  // for, and the fields shed first: the step a chain is stuck on is why this
  // page was opened.
  const notice = panel.notice === undefined ? 0 : 1;
  const budget = detailRows(panel.renderHeight, 2 + notice, LIST_VISIBLE_ROWS, 2);
  const stepRows = budget.window;
  const body = fitFields(panel, groups, budget.fields);
  body.push("", theme.fg("muted", ` Steps, in run order (${String(task.steps.length)}):`));
  if (task.steps.length === 0) {
    body.push(theme.fg("muted", "  no step queued yet"));
  }
  // Two lines say how much is hidden, one above and one below, so they are taken
  // from the window rather than pushing the frame past the pane.
  const rows = Math.max(1, task.steps.length > stepRows ? stepRows - 2 : stepRows);
  const top = Math.max(0, Math.min(task.cursor - rows + 1, task.steps.length - rows));
  const room = Math.max(20, width - 4);
  if (top > 0) body.push(theme.fg("muted", `  … ${String(top)} earlier above`));
  task.steps.slice(top, top + rows).forEach((id, offset) => {
    const index = top + offset;
    const step = stepRecord(panel, id);
    const status = step?.status ?? "waiting";
    const marker = index === task.cursor ? theme.fg("accent", "›") : " ";
    const mark = theme.fg(stepColour(status), STEP_MARK[status]);
    const name = `${String(index + 1)}. ${step?.name ?? id}`;
    // A step that has not run yet has no duration of its own, and a bare dash says
    // that more honestly than the wait since it was queued does.
    const duration =
      step === undefined || status === "waiting"
        ? "—"
        : formatDuration(Math.max(0, (step.endedAt ?? panel.now()) - step.createdAt));
    const code =
      step?.kind === "process" && step.exitCode !== undefined && step.exitCode !== null
        ? `exit ${String(step.exitCode)}`
        : "";
    // Status and name lead, so a narrow pane keeps the fact that explains the
    // chain and the step it is on; the numbers trail and go first when cut.
    const facts = [code, duration].filter((cell) => cell.length > 0).join(" · ");
    const line = `${marker} ${mark} ${pad(status, 9)} ${name}${facts.length > 0 ? ` · ${facts}` : ""}`;
    body.push(`${truncateToWidth(line.trimEnd(), room, "…", false)}  ${theme.fg("muted", id)}`);
  });
  const below = Math.max(0, task.steps.length - top - rows);
  if (below > 0)
    body.push(theme.fg("muted", `  … ${String(below)} more step${below === 1 ? "" : "s"}`));

  if (panel.notice !== undefined) body.push(theme.fg("warning", `  ${panel.notice}`));
  return panel.frame(
    `chain: ${task.name}`,
    `${task.id} · ${task.status} · ${chainPlace(panel, task)}`,
    body,
    "← list · k stop from the running step · alt+q close",
    width,
  );
}
