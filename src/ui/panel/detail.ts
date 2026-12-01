/**
 * The task detail: one record opened onto its numbers, its output tail, its fires
 * or the tool calls one iteration made. Pure drawing over the panel's state — the
 * tail is read by the panel and handed in, so nothing here touches a file.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { renderList } from "./list.js";
import { renderChainDetail } from "./render-chain.js";
import { renderCommandLoopDetail } from "./render-command-loop.js";
import { renderLoopDetail } from "./render-loop.js";
import { renderProcessDetail } from "./render-process.js";
import type { PanelView } from "./view.js";

export { renderIterationDetail } from "./render-iteration.js";
export { block, detailRows, windowRowsFor } from "./render-parts.js";

export function renderDetail(panel: PanelView, width: number): string[] {
  const row = panel.detailRow();
  if (row === undefined) return renderList(panel, width);
  if (row.task.kind === "prompt-loop") return renderLoopDetail(panel, row, width);
  if (row.task.kind === "cmd-loop") return renderCommandLoopDetail(panel, row, width);
  if (row.task.kind === "chain") return renderChainDetail(panel, row, width);
  return renderProcessDetail(panel, width);
}
