/**
 * The panel's wake-source area: one compact summary line above the list, with the
 * detailed state of each source behind `w` on the source page (ADR-0063, ADR-0075).
 * The trailing `w details` hint keeps that entry visible after the collapse.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { PanelView } from "./view.js";

/** Rows the source area takes from the list body; zero when it has nothing to show. */
export function wakeSourceAreaRows(panel: PanelView): number {
  if (panel.wakeSources.length === 0) return 0;
  const notices = panel.wakeSources.filter((source) => source.exclusiveNotice !== undefined).length;
  return 1 + notices;
}

/** The single summary line: total, listeners and any non-found states worth acting on. */
function summaryLine(panel: PanelView): string {
  const theme = panel.theme;
  const sources = panel.wakeSources;
  const listening = sources.filter((source) => source.listeners.length > 0).length;
  const pending = sources.filter((source) => source.state === "pending").length;
  const skipped = sources.filter((source) => source.state === "skipped").length;
  const failed = sources.filter((source) => source.state === "failed").length;
  const notices = sources.filter((source) => source.exclusiveNotice !== undefined).length;

  let line = `${theme.fg("muted", " Wake sources ")}${theme.fg("text", String(sources.length))}${theme.fg("muted", ` · ${String(listening)} listening`)}`;
  if (pending > 0) line += theme.fg("warning", ` · ${String(pending)} pending`);
  if (skipped > 0) line += theme.fg("warning", ` · ${String(skipped)} skipped`);
  if (failed > 0) line += theme.fg("error", ` · ${String(failed)} failed`);
  if (notices > 0) line += theme.fg("warning", ` · ${String(notices)} notice`);
  line += theme.fg("muted", " · w details");
  return line;
}

/** The summary line plus one warning line per exclusive-conflict notice. */
export function renderWakeSources(panel: PanelView): string[] {
  if (panel.wakeSources.length === 0) return [];
  const notices = panel.wakeSources
    .filter((source) => source.exclusiveNotice !== undefined)
    .map((source) => panel.theme.fg("warning", `  ${source.exclusiveNotice ?? ""}`));
  return [summaryLine(panel), ...notices];
}
