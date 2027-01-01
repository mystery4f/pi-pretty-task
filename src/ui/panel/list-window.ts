/**
 * The row arithmetic shared by the list renderer and the key handlers that move
 * or scroll the cursor: both must agree on how many rows fit in the fixed-height
 * panel, including the optional query, notice and release-hint lines.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { waitingHint } from "../../tasks/process/waiting.js";
import { LIST_VISIBLE_ROWS } from "./model.js";
import type { PanelView } from "./view.js";
import { wakeSourceAreaRows } from "./wake-sources.js";

export interface ListWindow {
  /** Rows of task rows that fit, not counting the paging line. */
  readonly rows: number;
  readonly paged: boolean;
  /** Rows available inside the frame before the footer. */
  readonly bodyRoom: number;
}

/** The line above the keys when pi is waiting on something this extension can let go. */
export function inFrontHint(panel: Pick<PanelView, "source">): string | undefined {
  const counts = panel.source.waiting?.();
  if (counts === undefined) return undefined;
  return waitingHint(counts, panel.source.shortcuts.release.label);
}

/**
 * Rows a list page can draw in the fixed panel height. The header (three bands,
 * plus the query line while one is set), the top/bottom borders, the footer pair
 * and an optional in-front hint are paid for first; the task rows then split
 * what is left with the paging line and a notice.
 */
export function listWindowFor(panel: PanelView): ListWindow {
  const header = 3 + (panel.query.length > 0 ? 1 : 0);
  const inFront = inFrontHint(panel) === undefined ? 0 : 1;
  const notice = panel.notice === undefined ? 0 : 1;
  const bodyRoom = Math.max(1, panel.renderHeight - header - 2 - inFront);
  const area = wakeSourceAreaRows(panel);
  const rowCap = Math.min(LIST_VISIBLE_ROWS, Math.max(1, bodyRoom - notice - area));
  if (panel.rows.length <= rowCap) {
    return { rows: Math.max(1, panel.rows.length), paged: false, bodyRoom };
  }
  const rows = Math.max(1, Math.min(LIST_VISIBLE_ROWS, bodyRoom - notice - area - 1));
  return { rows, paged: true, bodyRoom };
}
