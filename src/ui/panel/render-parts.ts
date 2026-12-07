/**
 * The drawing primitives every detail page shares: one field, one wrapped block, the output window and the row arithmetic around it. Pure over the panel's state — the tail is read by the panel and handed in, so nothing here touches a file.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { formatClockTime, formatDuration } from "../../tasks/base/format.js";
import { foreign } from "./foreign.js";
import { promptBody } from "./format.js";
import { pad } from "./keys.js";
import {
  DETAIL_FIELD_RESERVE,
  DETAIL_MIN_OUTPUT_LINES,
  DETAIL_OUTPUT_LINES,
  DETAIL_WIDE_MIN_WIDTH,
  FRAME_ROWS,
  LABEL_WIDTH,
  type PanelTaskView,
} from "./model.js";
import type { PanelView } from "./view.js";

/**
 * How a pane's rows split between a detail's fields and the window under them.
 *
 * The window is what the reader came for — the tail, the calls, the fires — so it
 * takes `DETAIL_MIN_OUTPUT_LINES` first and grows only towards `cap`. The fields
 * take the rest of `DETAIL_FIELD_RESERVE` or less, and are what a pane too short
 * for both goes without. `below` counts the lines a page draws under the window
 * (a blank, a heading, a notice); the two box borders are added here.
 */
export function detailRows(
  height: number,
  below: number,
  cap = DETAIL_OUTPUT_LINES,
  least = DETAIL_MIN_OUTPUT_LINES,
): { readonly window: number; readonly fields: number } {
  const available = Math.max(1, height - FRAME_ROWS - 2 - below);
  const window = Math.min(
    available,
    Math.min(cap, Math.max(least, available - DETAIL_FIELD_RESERVE)),
  );
  return { window, fields: Math.max(0, available - window) };
}

/** The window under a page whose body draws three lines below it. */
export function windowRowsFor(
  height: number,
  cap = DETAIL_OUTPUT_LINES,
  least = DETAIL_MIN_OUTPUT_LINES,
): number {
  return detailRows(height, 3, cap, least).window;
}

/**
 * The fields that fit, in reading order. A page passes one group per line block,
 * and a group is kept or dropped whole so a field never leaves half a block
 * behind; what did not fit is named in one line at the end, because a page that
 * silently drops its own facts reads as a page that had none.
 */
export function fitFields(
  panel: PanelView,
  groups: readonly (readonly string[])[],
  room: number,
): string[] {
  const total = groups.reduce((sum, group) => sum + group.length, 0);
  if (total <= room) return groups.flat();
  // The marker costs a line of its own, so the fields get one less.
  const kept: string[] = [];
  let dropped = 0;
  for (let index = 0; index < groups.length; index += 1) {
    const group = groups[index] ?? [];
    if (kept.length + group.length > room - 1) {
      dropped = groups.length - index;
      break;
    }
    kept.push(...group);
  }
  if (dropped === 0) return kept;
  if (kept.length + 1 > room) return kept;
  const hidden = `  … ${String(dropped)} more field${dropped === 1 ? "" : "s"} — a taller pane shows them`;
  return [...kept, panel.theme.fg("dim", hidden)];
}

/** Visible slice of the detail buffer, as half-open `[from, to)`. */
export function window(panel: PanelView): [number, number] {
  const total = panel.detailLines.length;
  const to = Math.max(0, total - panel.scrollBack);
  return [Math.max(0, to - windowRowsFor(panel.renderHeight)), to];
}

export function field(panel: PanelView, label: string, value: string): string[] {
  // Wide enough for the label column: one line, the value cut against the frame.
  if (panel.renderWidth >= DETAIL_WIDE_MIN_WIDTH) {
    // Cut here, once, against the frame: the border and the label take their share first.
    const room = Math.max(8, panel.renderWidth - 2 - LABEL_WIDTH - 2);
    const text = visibleWidth(value) > room ? truncateToWidth(value, room, "…", false) : value;
    return [`${panel.theme.fg("muted", labelCell(label))}${text}`];
  }
  // A narrow pane gives the value a line of its own: a label column would leave a
  // status word or a path nothing but an ellipsis.
  return [panel.theme.fg("muted", `${label}:`), ...wrapValue(panel, value, 2)];
}

/**
 * The label column. A label wider than the column is cut with an ellipsis and still
 * ends in a space: `pad` clips silently, so `Wake on failure:` used to print as
 * `Wake on failon` — the label and its value running into one word.
 */
function labelCell(label: string): string {
  const tag = `${label}:`;
  if (visibleWidth(tag) <= LABEL_WIDTH) return pad(tag, LABEL_WIDTH);
  return `${truncateToWidth(tag, LABEL_WIDTH - 1, "…", false)} `;
}

/** A long value — a command, a path, a prompt — wrapped under its label on a
 *  narrow pane and inline with it when the frame is wide, never truncated: the
 *  reason this page was opened is usually in the part that would be cut. */
export function block(panel: PanelView, label: string, value: string): string[] {
  const inline = panel.renderWidth >= DETAIL_WIDE_MIN_WIDTH;
  const indent = inline ? LABEL_WIDTH : 2;
  const room = Math.max(8, panel.renderWidth - 2 - indent - 2);
  const lines = wrapTextWithAnsi(value, room);
  const body = lines.length === 0 ? [""] : lines;
  if (!inline) return [panel.theme.fg("muted", `${label}:`), ...body.map((line) => `  ${line}`)];
  const tag = panel.theme.fg("muted", pad(`${label}:`, LABEL_WIDTH));
  const gap = " ".repeat(LABEL_WIDTH);
  return body.map((line, index) => (index === 0 ? `${tag}${line}` : `${gap}${line}`));
}

/** A value wrapped under an indent; the frame still cuts what is left over. */
function wrapValue(panel: PanelView, value: string, indent: number): string[] {
  const room = Math.max(8, panel.renderWidth - 4 - indent);
  const lines = wrapTextWithAnsi(value, room);
  const lead = " ".repeat(indent);
  return (lines.length === 0 ? [""] : lines).map((line) => `${lead}${line}`);
}

/**
 * The prompt's own block: the file's address, three lines of it and when it last
 * changed — plus whatever the record has to say about it. The prompt is a file,
 * and the whole of it is never drawn here: the iteration list below is what a
 * reader opens this page for (ticket #48).
 */
export function promptBlock(panel: PanelView, warning: string | undefined): string[] {
  const preview = panel.promptPreview;
  if (preview === undefined) return [];
  const theme = panel.theme;
  const body = promptBody(preview, warning);
  // The labelled value above continues at LABEL_WIDTH on a wide pane, so its own
  // sublines continue there too; a narrow pane starts both at 2 (ADR-0019).
  const indent = panel.renderWidth >= DETAIL_WIDE_MIN_WIDTH ? LABEL_WIDTH : 2;
  const sub = (text: string, colour: "dim" | "warning"): string[] =>
    wrapValue(panel, text, indent).map((line) => theme.fg(colour, line));
  return [
    ...block(panel, "Prompt file", preview.path),
    // The warning sits right under the path it is about; a fired loop that had to
    // rebuild the file carries it even now that the file reads fine again.
    ...(body.problem === undefined ? [] : sub(body.problem, "warning")),
    ...body.lines.flatMap((line) => sub(line, "dim")),
    ...(body.changed === undefined ? [] : sub(body.changed, "dim")),
  ];
}

/**
 * The session that owns a row, printed only when it is not this one: the list had
 * room for six characters, the detail has room to name the whole session so a
 * reader can go and ask it (ticket #27).
 */
export function sessionField(panel: PanelView, row: PanelTaskView): string[] {
  if (!foreign(panel, row) || row.sessionId === undefined) return [];
  return field(panel, "Session", panel.theme.fg("dim", row.sessionId));
}

/** Absolute clock plus age: the list shows only the age, the detail can afford both. */
export function updatedText(panel: PanelView, updatedAt: number): string {
  const age = formatDuration(Math.max(0, panel.now() - updatedAt));
  return `${formatClockTime(updatedAt)} · ${age} ago`;
}
