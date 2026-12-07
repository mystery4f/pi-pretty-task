/**
 * Another session's row. It lives here rather than in the list renderer because the
 * detail renderers need it and must not import the list they fall back to.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { PanelTaskView } from "./model.js";
import type { PanelView } from "./view.js";

/** True when the row belongs to another session's store: readable here, never managed here. */
export function foreign(panel: PanelView, row: PanelTaskView | undefined): boolean {
  return row?.sessionId !== undefined && row.sessionId !== panel.source.sessionId;
}
