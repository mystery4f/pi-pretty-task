/**
 * The page intents: open a record, walk its fires and calls, leave it again.
 * Every method here is one key's meaning (see `input.ts`); it changes the panel's
 * state only through `PanelHost`, and the reads it needs go through the panel's
 * own `readTail` / `readPrompt` so a file is never touched from here.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { windowRowsFor } from "./detail.js";
import { LIST_VISIBLE_ROWS, PANEL_FILTERS, type PanelTab, QUERY_MAX_LENGTH } from "./model.js";
import { newestFire } from "./order.js";
import { scrollListTo } from "./selection.js";
import type { PanelHost } from "./view.js";

/** `/` — the next keystrokes are a query, not a command. */
export function beginSearch(panel: PanelHost): void {
  panel.searching = true;
  panel.paint();
}

/** `alt+q` in search — the query stays on screen, the keys go back to commands. */
export function endSearch(panel: PanelHost): void {
  panel.searching = false;
  panel.paint();
}

/** Re-filter on a new query and paint; every record is already in hand. */
export function enterQuery(panel: PanelHost, query: string): void {
  panel.query = query.slice(0, QUERY_MAX_LENGTH);
  panel.applyFilters();
  panel.paint();
}

/** Move the list cursor by `delta`, keeping the selected row on screen. */
export function moveCursor(panel: PanelHost, delta: number): void {
  if (panel.rows.length === 0) return;
  const current = panel.rows.findIndex((row) => row.task.id === panel.selectedId);
  const base = current === -1 ? 0 : current;
  const next = Math.min(panel.rows.length - 1, Math.max(0, base + delta));
  panel.selectedId = panel.rows[next]?.task.id;
  scrollListTo(panel, next);
  panel.paint();
}

/** Enter on the list: open the selected record, or say there is nothing to open. */
export function openPage(panel: PanelHost): void {
  if (panel.rows.length === 0) {
    panel.notify(
      "No tasks to open yet — run a command with pretty_task_bg_run and it appears here.",
    );
    return;
  }
  panel.detailId = panel.selectedId;
  panel.mode = "detail";
  panel.following = true;
  panel.scrollBack = 0;
  panel.callTop = 0;
  // A loop opens on its newest history row; a process opens on its output tail.
  panel.iterationFire = newestFire(panel.detailRow()?.task);
  panel.iterationTop = 0;
  panel.enqueue(async () => {
    await panel.readTail();
    await panel.readPrompt();
    panel.paint();
  });
}

/** Enter on a fire: the process record it left behind, at its own tail. */
export function openProcessPage(panel: PanelHost, taskId: string, fire: number): void {
  panel.iterationFire = fire;
  panel.detailId = taskId;
  panel.mode = "detail";
  panel.following = true;
  panel.scrollBack = 0;
  panel.enqueue(async () => {
    await panel.readTail();
    await panel.readPrompt();
    panel.paint();
  });
}

/**
 * `←` from a fire: the record it was started by, without leaving the detail.
 * The fire's own page emptied the prompt block, so the way back reads it again
 * rather than leaving a hole until the next refresh tick.
 */
export function showDetailOf(panel: PanelHost, id: string | undefined): void {
  panel.detailId = id;
  panel.enqueue(async () => {
    await panel.readTail();
    await panel.readPrompt();
    panel.paint();
  });
}

/** Enter on an iteration: the calls of one turn. */
export function openIterationPage(panel: PanelHost, fire: number): void {
  panel.iterationFire = fire;
  panel.callTop = 0;
  panel.mode = "iteration";
  panel.paint();
}

/** `←` out of a detail: back to the list the reader came from. */
export function backToList(panel: PanelHost): void {
  panel.mode = "list";
  panel.paint();
}

/** `←` out of an iteration: back to the detail of the loop it belongs to. */
export function backToLoopPage(panel: PanelHost): void {
  panel.mode = "detail";
  panel.callTop = 0;
  panel.paint();
}

/** `←` out of a loop detail: the fire cursor has no meaning in the list. */
export function clearFireCursor(panel: PanelHost): void {
  panel.iterationTop = 0;
}

/** `←` out of an iteration detail: the next one opens at its own top. */
export function clearCallCursor(panel: PanelHost): void {
  panel.callTop = 0;
}

/** Walk the newest-first history, keeping the picked fire and its window. */
export function showFire(panel: PanelHost, fire: number, index: number): void {
  panel.iterationFire = fire;
  if (index < panel.iterationTop) panel.iterationTop = index;
  const rows = windowRowsFor(panel.renderHeight, LIST_VISIBLE_ROWS, 2);
  if (index >= panel.iterationTop + rows) {
    panel.iterationTop = index - rows + 1;
  }
  panel.paint();
}

/** Two new lines come from the reader scrolling back through the output. */
export function scrollTail(panel: PanelHost, delta: number): void {
  const oldest = Math.max(0, panel.detailLines.length - windowRowsFor(panel.renderHeight));
  const next = Math.min(oldest, Math.max(0, panel.scrollBack + delta));
  if (next === panel.scrollBack) return;
  panel.scrollBack = next;
  if (next > 0) {
    // Scrolled up: the buffer is frozen so the reader's place stays put.
    panel.following = false;
    panel.paint();
    return;
  }
  // Back at the newest line: the tail moves again, freshly read.
  followTail(panel);
}

/** `r`, or scrolling back to the newest line: read the tail again and follow it. */
export function followTail(panel: PanelHost): void {
  panel.following = true;
  panel.scrollBack = 0;
  panel.enqueue(async () => {
    await panel.readTail();
    await panel.readPrompt();
    panel.paint();
  });
}

/** Move the call cursor inside one iteration, never past its oldest call. */
export function scrollCalls(panel: PanelHost, delta: number, calls: number): void {
  const oldest = Math.max(0, calls - windowRowsFor(panel.renderHeight));
  const next = Math.min(oldest, Math.max(0, panel.callTop + delta));
  if (next === panel.callTop) return;
  panel.callTop = next;
  panel.paint();
}

/** A page key: take the whole keyboard to that page and drop the detail behind it. */
export function selectPage(panel: PanelHost, next: PanelTab): void {
  if (next === panel.tab && panel.mode === "list" && !panel.searching) return;
  panel.selectedByTab[panel.tab] = panel.selectedId;
  panel.tab = next;
  panel.remember(next);
  panel.mode = "list";
  panel.searching = false;
  panel.detailId = undefined;
  panel.detailLines = [];
  panel.detailError = undefined;
  panel.promptPreview = undefined;
  panel.following = true;
  panel.scrollBack = 0;
  panel.selectedId = panel.selectedByTab[next];
  panel.listTop = 0;
  panel.notice = undefined;
  panel.applyFilters();
  panel.paint();
}

/**
 * `f` walks all → running → failed → done → signal inside the open page, and
 * round again. The order lives in `PANEL_FILTERS`; this method reads it.
 */
export function cycleFilter(panel: PanelHost): void {
  const index = PANEL_FILTERS.indexOf(panel.filter);
  panel.filter = PANEL_FILTERS[(index + 1) % PANEL_FILTERS.length] ?? "all";
  // Every record is already in hand, so the filter narrows the view without a read.
  panel.applyFilters();
  panel.notify(panel.filter === "all" ? "showing every status" : `showing ${panel.filter}`);
}

/** `o`: add or drop the rows another session started, read-only (ticket #27). */
export function toggleOthers(panel: PanelHost): void {
  panel.showOthers = !panel.showOthers;
  if (!panel.showOthers) {
    panel.otherRows = [];
    panel.notify("showing this session only");
  } else if (panel.source.others === undefined) {
    panel.notify("No other sessions can be seen from here.");
  } else {
    panel.notify("showing other sessions read-only");
  }
  panel.applyFilters();
  panel.paint();
  if (panel.showOthers) {
    panel.enqueue(async () => {
      await panel.refresh();
      panel.paint();
    });
  }
}
