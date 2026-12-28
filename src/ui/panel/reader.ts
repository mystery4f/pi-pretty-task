/**
 * The two reads the detail page needs: a process task's output tail and a
 * prompt loop's prompt file. Both go through `PanelSource`, so the panel never
 * joins a path or opens a file itself, and both land on the panel only if the
 * reader is still on the record the read was started for.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { messageOf, tailLines } from "./format.js";
import { DETAIL_TAIL_LINES } from "./model.js";
import type { PanelHost } from "./view.js";

/** Read the open source's history, ignoring a read that finished after the page moved. */
export async function readSourceHistory(panel: PanelHost): Promise<void> {
  const id = panel.sourceId;
  if (id === undefined || panel.source.wakeHistory === undefined) {
    panel.sourceHistory = [];
    return;
  }
  try {
    const history = await panel.source.wakeHistory(id);
    if (panel.sourceId !== id) return;
    panel.sourceHistory = history;
  } catch {
    if (panel.sourceId === id) panel.sourceHistory = [];
  }
}

/** Read the open event loop's source history, only keeping the read for the same detail. */
export async function readEventHistory(panel: PanelHost): Promise<void> {
  const row = panel.detailRow();
  const id = panel.detailId;
  if (
    row?.task.kind !== "event-loop" ||
    id === undefined ||
    panel.source.wakeHistory === undefined
  ) {
    panel.eventHistory = [];
    return;
  }
  try {
    const loopId = row.task.id;
    const history = await panel.source.wakeHistory(row.task.trigger.source);
    if (panel.detailId !== id) return;
    panel.eventHistory = history.filter((entry) =>
      entry.outcomes.some((item) => item.loopId === loopId),
    );
  } catch {
    if (panel.detailId === id) panel.eventHistory = [];
  }
}
/**
 * The open process's output file, read through the source: only a process task
 * has one, so a loop detail never asks for it. A row `o` brought in reads the
 * output from its own session's store, which is still only a read — the file
 * belongs to that session, not to this panel. An unreadable file keeps the
 * metadata on screen and explains itself below.
 */
export async function readTail(panel: PanelHost): Promise<void> {
  const row = panel.detailRow();
  if (row?.task.kind !== "process") return;
  const id = panel.detailId;
  if (id === undefined) return;
  try {
    const tail = await panel.source.tail(id, row.sessionId);
    panel.detailLines = tail === undefined ? [] : tailLines(tail.text, DETAIL_TAIL_LINES);
    panel.detailTruncated = tail?.truncated === true;
    panel.detailError = undefined;
  } catch (error) {
    panel.detailError = messageOf(error);
  }
}

/**
 * The open loop's prompt file, read through the loop's own layer: the panel
 * never joins a path or opens a file. A source that cannot read prompt files,
 * a chain, or a process leaves nothing here, and the page then says nothing
 * about a prompt rather than something wrong.
 */
export async function readPrompt(panel: PanelHost): Promise<void> {
  const row = panel.detailRow();
  const id = panel.detailId;
  panel.promptPreview = undefined;
  if (row?.task.kind !== "prompt-loop" || id === undefined) return;
  if (panel.source.prompt === undefined) return;
  try {
    const preview = await panel.source.prompt(id, row.sessionId);
    // The reader may have moved on while the file was being read.
    if (panel.detailId !== id) return;
    panel.promptPreview = preview;
  } catch {
    // The loop's own layer never throws; a source that does has nothing to show,
    // and the page draws no prompt block rather than a guessed one.
    panel.promptPreview = undefined;
  }
}
