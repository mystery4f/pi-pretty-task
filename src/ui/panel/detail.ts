/**
 * The task detail: one record opened onto its numbers, its output tail, its fires
 * or the tool calls one iteration made. Pure drawing over the panel's state — the
 * tail is read by the panel and handed in, so nothing here touches a file.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { PAGE_KINDS } from "./kinds.js";
import { renderList } from "./list.js";
import type { PanelView } from "./view.js";

export { renderIterationDetail } from "./render-iteration.js";
export { block, detailRows, windowRowsFor } from "./render-parts.js";

export function renderDetail(panel: PanelView, width: number): string[] {
  const row = panel.detailRow();
  if (row === undefined) return renderList(panel, width);
  return PAGE_KINDS[row.task.kind].render(panel, row, width);
}
