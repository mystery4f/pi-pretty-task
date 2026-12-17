/**
 * Which rows the reader may open, which one is selected, and how much each row
 * grew. The panel owns the state; every function here takes it as `panel` and
 * writes only the fields it names.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { formatBytes } from "../../tasks/base/format.js";
import type { Task } from "../../tasks/base/task.js";
import { stepRecord } from "./chain-steps.js";
import { listWindowFor } from "./list-window.js";
import type { PanelTaskView } from "./model.js";
import { bestMatchFirst, mostRecentlyChangedFirst } from "./order.js";
import { bestFieldMatch, type RowMatch } from "./query.js";
import { inTab, passesFilter } from "./row-filter.js";
import type { PanelHost } from "./view.js";

/**
 * Recompute what the reader may open: the page's roots, then the status filter,
 * then the query. A child record is never a row, so a fire or a step can never
 * pull its parent in (ADR-0014); the counts stay over every record and never
 * follow either narrowing (ADR-0012).
 */
export function applyFilters(panel: PanelHost): void {
  panel.matchScores.clear();
  const page = (rows: readonly PanelTaskView[]): PanelTaskView[] =>
    rows
      .filter((row) => inTab(row.task, panel.tab))
      .filter((row) => passesFilter(row.task, panel.filter))
      .filter((row) => {
        if (panel.query.length === 0) return true;
        const match = matchField(panel, row.task);
        if (match === undefined) return false;
        panel.matchScores.set(row, match);
        return true;
      });
  // Another session's rows join the page only behind `o`, and they obey the same
  // page, filter and query as this session's own, so a search never reaches across
  // into another session by accident (ticket #27).
  const shown = [...page(panel.allRows), ...page(panel.otherRows)];
  panel.rows = shown.sort(
    panel.query.length === 0 ? mostRecentlyChangedFirst : bestMatchFirst(panel.matchScores),
  );
  keepSelection(panel);
}

/**
 * Where the query lands on a row, or undefined when it misses. A chain row
 * displays its step names, so those are matchable words; nothing a row does not
 * display — a step's command, a fire's id — can bring a row back (ticket #27).
 */
export function matchField(panel: PanelHost, task: Task): RowMatch | undefined {
  // A chain row displays its step names, so those are matchable words; a step
  // with no name is not one.
  const steps: { name: string; index: number }[] = [];
  if (task.kind === "chain") {
    task.steps.forEach((id, index) => {
      const name = stepRecord(panel, id)?.name ?? "";
      if (name !== "") steps.push({ name, index });
    });
  }
  return bestFieldMatch(task, panel.query, steps);
}

/**
 * Hold the selected task across a refresh or a narrower query, or fall back to
 * the first row. Ranking can lift the held task above the scroll window, so the
 * window follows it; a query never hides the row a reader is standing on.
 */
export function keepSelection(panel: PanelHost): void {
  const index = panel.rows.findIndex((row) => row.task.id === panel.selectedId);
  if (index < 0) {
    panel.selectedId = panel.rows[0]?.task.id;
    panel.listTop = 0;
    return;
  }
  scrollListTo(panel, index);
}

/**
 * Remember how much each task grew since the last look, so a list row can say
 * `+4.1KB ↑` the way a file manager shows a download. A finished task keeps its
 * final size and shows no arrow.
 */
export function trackGrowth(panel: PanelHost): void {
  const now = Date.now();
  for (const row of panel.rows) {
    const before = panel.lastBytes.get(row.task.id);
    panel.lastBytes.set(row.task.id, row.outputBytes);
    if (before === undefined || row.outputBytes <= before) continue;
    panel.recentGrowth.set(row.task.id, { bytes: row.outputBytes - before, at: now });
  }
}

/** The `+size ↑` a still-growing task shows for a few seconds after a refresh. */
export function growthText(panel: PanelHost, row: PanelTaskView): string {
  const recent = panel.recentGrowth.get(row.task.id);
  if (recent === undefined || Date.now() - recent.at >= 3000) return "";
  return ` ${panel.theme.fg("warning", `+${formatBytes(recent.bytes)} ↑`)}`;
}

/** Keep row `index` inside the list window. */
export function scrollListTo(panel: PanelHost, index: number): void {
  if (index < panel.listTop) panel.listTop = index;
  const rows = listWindowFor(panel).rows;
  if (index >= panel.listTop + rows) panel.listTop = index - rows + 1;
}
