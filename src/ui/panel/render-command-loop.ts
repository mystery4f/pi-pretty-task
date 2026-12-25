/**
 * The command-loop detail page: schedule facts, then the fires the loop produced, newest first.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { truncateToWidth } from "@earendil-works/pi-tui";
import { formatBytes, formatClockTime, formatDuration } from "../../tasks/base/format.js";
import { STATUS_COLOUR } from "../status-colour.js";
import {
  failureStreak,
  fireLine,
  firesHeading,
  firesText,
  missedText,
  nextFireText,
} from "./format.js";
import { LIST_VISIBLE_ROWS, type PanelTaskView } from "./model.js";
import { block, detailRows, field, fitFields, sessionField, updatedText } from "./render-parts.js";
import type { PanelView } from "./view.js";

/** A command loop detail: schedule facts, then the fires it produced, newest first. */
export function renderCommandLoopDetail(
  panel: PanelView,
  row: PanelTaskView,
  width: number,
): string[] {
  const theme = panel.theme;
  const task = row.task;
  // The dispatcher only picks this renderer for its own kind.
  if (task.kind !== "cmd-loop") return [];
  const colour = STATUS_COLOUR[task.status];
  const envCount = Object.keys(task.env ?? {}).length;
  const variables = `${String(envCount)} variable${envCount === 1 ? "" : "s"}`;
  const streak = failureStreak(task);
  // A streak explains why the next fire is later than the expression says, so it
  // sits with the schedule facts and never rewrites them (ADR-0017). The signal
  // and the last exit follow the same rule (ADR-0018): what a subscriber reports
  // is a fact about the command, not part of its schedule.
  const streakFacts: string[] =
    streak > 0 ? field(panel, "Failures", `${String(streak)} in a row`) : [];
  const signalFacts: string[] = [];
  if (task.notifyExitCodes !== undefined && task.notifyExitCodes.length > 0) {
    const codes = task.notifyExitCodes.map((code) => `exit ${String(code)}`).join(", ");
    signalFacts.push(...field(panel, "Signal on", codes));
    const since =
      task.signalRaisedAt === undefined ? "" : ` since ${formatClockTime(task.signalRaisedAt)}`;
    signalFacts.push(
      ...field(
        panel,
        "Signal",
        task.signalRaised === true ? theme.fg("warning", `raised${since}`) : "clear",
      ),
    );
  }
  // A short pane keeps the schedule, the streak, the signal and the last exit —
  // everything that says whether this loop is healthy — and drops paths first.
  const groups: string[][] = [
    field(panel, "Status", theme.fg(colour, task.status)),
    field(panel, "Kind", task.kind),
    sessionField(panel, row),
    field(panel, "Runtime", formatDuration(row.elapsedMs)),
    field(panel, "Updated", updatedText(panel, task.updatedAt)),
    field(panel, "Schedule", task.schedule),
    field(panel, "Fires", `${firesText(task)}${missedText(task)}`),
    field(panel, "Next fire", nextFireText(task, row, streak > 0)),
    field(
      panel,
      "Last fire",
      task.lastFireAt === undefined ? "—" : formatClockTime(task.lastFireAt),
    ),
    streakFacts,
    signalFacts,
    field(panel, "Last exit", lastExitText(task.lastExitCode)),
    field(panel, "Env", envCount === 0 ? "—" : variables),
    field(panel, "Wake", task.wakeOnFailure === false ? "off" : "on failure"),
    task.expiresAt === undefined ? [] : field(panel, "Expires", formatClockTime(task.expiresAt)),
    task.endedAt === undefined ? [] : field(panel, "Ended", formatClockTime(task.endedAt)),
    task.error === undefined ? [] : block(panel, "Error", theme.fg(colour, task.error)),
    block(panel, "Command", task.command),
    task.cwd === undefined ? [] : block(panel, "CWD", task.cwd),
    task.lastOutputPath === undefined ? [] : block(panel, "Last output", task.lastOutputPath),
    field(
      panel,
      "Size",
      task.lastOutputBytes === undefined ? "—" : formatBytes(task.lastOutputBytes),
    ),
  ];

  const notice = panel.notice === undefined ? 0 : 1;
  const budget = detailRows(panel.renderHeight, 2 + notice, LIST_VISIBLE_ROWS, 2);
  const listRows = budget.window;
  const body = fitFields(panel, groups, budget.fields);
  body.push("", theme.fg("muted", firesHeading(task)));

  const rows = Math.max(1, listRows - 2);
  const newestFirst = [...task.fireHistory].toReversed();
  if (newestFirst.length === 0) {
    body.push(theme.fg("muted", "  no fire recorded yet"));
  } else {
    const selected = panel.currentFire(task);
    const top = Math.min(Math.max(0, panel.iterationTop), Math.max(0, newestFirst.length - rows));
    const visible = newestFirst.slice(top, top + rows);
    if (top > 0) body.push(theme.fg("muted", `  … ${String(top)} newer above`));
    for (const fire of visible) {
      const marker = fire.fire === selected?.fire ? theme.fg("accent", "›") : " ";
      const text = fireLine(fire);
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
    "↑/↓ select · Enter fire · ← list · k stop · alt+q close",
    width,
  );
}

/** An unknown exit code reaches the record as `null` (a killed fire, a timeout), so
 *  the page has to read that as "nothing to show" rather than printing `null`. */
function lastExitText(code: number | null | undefined): string {
  return code === undefined || code === null ? "—" : String(code);
}
