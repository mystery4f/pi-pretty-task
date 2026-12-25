/**
 * The process detail page: the record's numbers and the output tail under them.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { formatBytes, formatClockTime, formatDuration } from "../../tasks/base/format.js";
import { STATUS_COLOUR } from "../status-colour.js";
import { fittedFooter, PROCESS_KEYS } from "./keys.js";
import type { PanelTaskView } from "./model.js";
import {
  block,
  detailRows,
  field,
  fitFields,
  sessionField,
  updatedText,
  window,
  windowRowsFor,
} from "./render-parts.js";
import type { PanelView } from "./view.js";

export function renderProcessDetail(panel: PanelView, row: PanelTaskView, width: number): string[] {
  const theme = panel.theme;
  // The dispatcher only picks this renderer for its own kind.
  if (row.task.kind !== "process") return [];
  const task = row.task;
  const colour = STATUS_COLOUR[task.status];
  // Facts in the order a stuck run is diagnosed — what it is, whether it still
  // runs, how it ended — and the paperwork (paths, size) after that, so a short
  // pane keeps the verdict and hides the last lines instead of the tail output.
  const groups: string[][] = [
    field(panel, "Name", theme.fg("accent", task.name)),
    field(panel, "ID", theme.fg("accent", task.id)),
    sessionField(panel, row),
    field(panel, "Status", theme.fg(colour, task.status)),
    field(panel, "Runtime", formatDuration(row.elapsedMs)),
    field(panel, "Updated", updatedText(panel, task.updatedAt)),
    task.exitCode === undefined
      ? []
      : field(panel, "Exit code", theme.fg(colour, String(task.exitCode))),
    task.killReason === undefined ? [] : field(panel, "Kill reason", task.killReason),
    task.error === undefined ? [] : block(panel, "Error", theme.fg(colour, task.error)),
    task.endedAt === undefined ? [] : field(panel, "Ended", formatClockTime(task.endedAt)),
    block(panel, "Command", task.command),
    task.cwd === undefined ? [] : block(panel, "CWD", task.cwd),
    block(panel, "Output", task.outputPath),
    field(panel, "Size", formatBytes(row.outputBytes)),
    field(panel, "Started", formatClockTime(task.createdAt)),
    task.pid === undefined ? [] : field(panel, "PID", String(task.pid)),
  ];

  // The tail keeps whatever the pane has once the frame and the fields are paid
  // for; under the box sit one blank line, its heading and the position line.
  const notice = panel.notice === undefined ? 0 : 1;
  const budget = detailRows(panel.renderHeight, 3 + notice);
  const tailRows = budget.window;
  const body = fitFields(panel, groups, budget.fields);
  body.push("", theme.fg("muted", " Output tail:"));
  body.push(...outputBox(panel, width - 2, tailRows));
  body.push(theme.fg("muted", ` ${position(panel)}`));

  if (panel.notice !== undefined) body.push(theme.fg("warning", `  ${panel.notice}`));
  const live = task.status === "running" ? "live tail refreshes every second" : "final output";
  return panel.frame(
    `task: ${task.name}`,
    `${task.id} · ${task.status} · ${live}`,
    body,
    // The keys shed whole entries on a narrow terminal: the frame would otherwise
    // cut the last one in half and leave the border a column off (ticket #34).
    fittedFooter(PROCESS_KEYS, Math.max(1, width - 3)),
    width,
  );
}

/** The output tail, inside its own thin border so it reads as a window, not a field. */
export function outputBox(
  panel: PanelView,
  width: number,
  rows = windowRowsFor(panel.renderHeight),
): string[] {
  const theme = panel.theme;
  const inner = Math.max(1, width - 2);
  const edge = (glyph: string): string => theme.fg("borderAccent", glyph);
  const row = (content = ""): string => {
    const cut =
      visibleWidth(content) > inner ? truncateToWidth(content, inner, "…", false) : content;
    return `${edge("│")}${cut}${" ".repeat(Math.max(0, inner - visibleWidth(cut)))}${edge("│")}`;
  };
  const lines = [edge(`╭${"─".repeat(inner)}╮`)];
  if (panel.detailError !== undefined) {
    lines.push(row(theme.fg("error", ` output unavailable: ${panel.detailError}`)));
  } else if (panel.detailLines.length === 0) {
    lines.push(row(theme.fg("muted", " no output yet")));
  } else {
    const [from, to] = window(panel);
    for (const line of panel.detailLines.slice(from, to)) lines.push(row(` ${line}`));
    if (panel.detailTruncated) lines.push(row(theme.fg("muted", " … older output left out")));
  }
  // Keep the window the same height whatever the output does: a box that grows
  // and shrinks under the reader's eyes is harder to scan than an empty one.
  while (lines.length < rows + 1) lines.push(row());
  lines.push(edge(`╰${"─".repeat(inner)}╯`));
  return lines;
}

/** Where the visible window sits: following the newest line, or a frozen range. */
export function position(panel: PanelView): string {
  if (panel.following || panel.detailLines.length === 0) return "following tail · ↑ scroll";
  const [from, to] = window(panel);
  const total = panel.detailLines.length;
  return `lines ${String(from + 1)}–${String(to)} of ${String(total)} · ↑/↓ scroll · r follows`;
}
