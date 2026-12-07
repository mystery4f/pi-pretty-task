/**
 * What a key does to the open record, whatever page the reader is on: stop it, stop
 * the page, run it again, name its output file, or scroll the tail a detail draws.
 * They live here — outside the keyboard dispatch — because a kind's detail page
 * answers its own keys, and would otherwise have to import the dispatch that
 * imports the table of pages.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { matchesKey } from "@earendil-works/pi-tui";
import type { Task } from "../../tasks/base/task.js";
import { foreign } from "./foreign.js";
import { messageOf } from "./format.js";
import { LIST_VISIBLE_ROWS, type PanelStopResult, READ_ONLY, selectedIndex } from "./model.js";
import { detailRows, windowRowsFor } from "./render-parts.js";
import type { TasksPanel } from "./tasks-panel.js";

/** One page of a detail's history: the rows its window draws, without the two
 *  lines that say what is scrolled out. */
export function detailWindowRows(panel: TasksPanel): number {
  return Math.max(1, detailRows(panel.renderHeight, 2, LIST_VISIBLE_ROWS, 2).window - 2);
}

/**
 * A detail page that scrolls a tail: left goes back (or to the loop a fire belongs
 * to), up and down move a line and a page at a time, `r` follows the tail again, and
 * the panel-wide `k`, `R`, `c` and `S` act on the open row.
 */
export function tailDetailInput(panel: TasksPanel, data: string): void {
  if (matchesKey(data, "left")) {
    const task = panel.detailRow()?.task;
    if (task?.kind === "process" && task.parentId !== undefined) {
      // A fire opened from its loop: the left arrow goes back to that loop, so
      // the reader never loses the schedule behind the run (ADR-0014).
      panel.showDetailOf(task.parentId);
      return;
    }
    panel.backToList();
    return;
  }
  if (matchesKey(data, "up")) {
    panel.scrollTail(1);
    return;
  }
  if (matchesKey(data, "down")) {
    panel.scrollTail(-1);
    return;
  }
  if (matchesKey(data, "pageUp")) {
    panel.scrollTail(windowRowsFor(panel.renderHeight));
    return;
  }
  if (matchesKey(data, "pageDown")) {
    panel.scrollTail(-windowRowsFor(panel.renderHeight));
    return;
  }
  if (data === "r") {
    panel.followTail();
    return;
  }
  if (data === "k") stopSelected(panel);
  if (data === "R") rerunSelected(panel);
  if (data === "c") showOutputPath(panel);
  if (data === "S") panel.saveDetailAsTemplate();
}

/** `k` stops the row in front of the reader, or the open record in a detail. */
export function stopSelected(panel: TasksPanel): void {
  // In a task detail `k` stops what is open: an expanded fire is its own record,
  // so stopping it must not end the schedule behind it (ADR-0015).
  const row = panel.mode === "detail" ? panel.detailRow() : panel.rows[selectedIndex(panel)];
  const id = row?.task.id;
  if (id === undefined) return;
  // Another session's task belongs to that session: this panel may read it, never
  // end it, so `k` says why and leaves the store alone (ticket #27).
  if (foreign(panel, row)) {
    panel.notify(READ_ONLY);
    return;
  }
  panel.enqueue(async () => {
    let result: PanelStopResult | undefined;
    try {
      result = await panel.source.stop(id);
    } catch (error) {
      panel.notify(`stop failed: ${messageOf(error)}`);
      return;
    }
    if (result === undefined) {
      panel.notify(`no such task: ${id}`);
    } else {
      const detail = result.detail === undefined ? "" : ` · ${result.detail}`;
      panel.notify(`stopped ${id} · ${result.outcome}${detail}`);
    }
    await panel.refresh();
    panel.paint();
  });
}

/** `a` stops every row the list shows, one store call at a time. */
export function stopAll(panel: TasksPanel): void {
  // `o` can put another session's rows on the page, and `a` stops only the ones
  // this session owns: the rest are there to be read (ticket #27).
  const ids = panel.rows.filter((row) => !foreign(panel, row)).map((row) => row.task.id);
  if (ids.length === 0) {
    panel.notify(panel.rows.length === 0 ? "No tasks to stop." : READ_ONLY);
    return;
  }
  panel.enqueue(async () => {
    let stopped = 0;
    let failed = 0;
    for (const id of ids) {
      try {
        const result = await panel.source.stop(id);
        if (result === undefined) failed += 1;
        else stopped += 1;
      } catch {
        failed += 1;
      }
    }
    // A stop that finds nothing is not a failure the reader can act on, so the
    // notice names both counts and leaves the detail in the rows themselves.
    panel.notify(
      failed === 0
        ? `stopped ${String(stopped)} tasks`
        : `stopped ${String(stopped)} · ${String(failed)} could not be stopped`,
    );
    await panel.refresh();
    panel.paint();
  });
}

/** `R` runs the selected command again; the old row stays as its own record. */
export function rerunSelected(panel: TasksPanel): void {
  // The key belongs to the page in front of the reader: an open fire is a process
  // record of its own, so `R` repeats that fire, not the loop above it (ticket #35).
  const row = panel.mode === "detail" ? panel.detailRow() : panel.rows[selectedIndex(panel)];
  if (row === undefined) {
    panel.notify("No task selected.");
    return;
  }
  // Another session started this command, so running it again is its decision, not
  // a reader's on a page that only borrowed the row (ticket #27).
  if (foreign(panel, row)) {
    panel.notify(READ_ONLY);
    return;
  }
  if (row.task.kind === "chain") {
    // A chain is a queue, and its steps are the commands: `R` has nothing to repeat
    // here, so the panel says so instead of starting something the reader did not ask
    // for. Starting the same pipeline again is a `pretty_task_bg_run` with the same `after`.
    panel.notify("A chain is a queue; run its steps again with pretty_task_bg_run.");
    return;
  }
  // A step of a chain is a move in its queue, not a command that stands alone:
  // repeating it here would run work the queue has not reached or has passed. The
  // reason is said out loud, because `R` on a row that looks like a process would
  // otherwise seem to have been ignored (ticket #35).
  if (
    row.task.kind === "process" &&
    row.task.parentId !== undefined &&
    row.task.fire === undefined
  ) {
    panel.notify(
      "A chain step runs inside its queue; run the chain again with pretty_task_bg_run.",
    );
    return;
  }
  if (row.task.kind !== "process") {
    panel.notify("A loop is scheduled, not run; create a new one instead.");
    return;
  }
  if (panel.source.rerun === undefined) {
    panel.notify("This view cannot start tasks.");
    return;
  }
  const id = row.task.id;
  panel.enqueue(async () => {
    try {
      // Called through the source: the store, not the panel, starts the process.
      const again = await panel.source.rerun?.(id);
      panel.notify(
        again === undefined ? `no such task: ${id}` : `ran ${id} again as ${again.task.id}`,
      );
      if (again !== undefined) panel.selectRow(again.task.id);
    } catch (error) {
      panel.notify(`rerun failed: ${messageOf(error)}`);
      return;
    }
    await panel.refresh();
    panel.paint();
  });
}

/** `c` puts the output path where it can be read, since the panel cannot copy it. */
export function showOutputPath(panel: TasksPanel): void {
  // As with `R`: the path belongs to the page in front of the reader, so an open
  // fire names its own file and a loop detail names the loop's (ticket #35).
  const row = panel.mode === "detail" ? panel.detailRow() : panel.rows[selectedIndex(panel)];
  if (row === undefined) {
    panel.notify("No task selected.");
    return;
  }
  panel.notify(outputNotice(row.task));
}

/**
 * Where a task's output goes, in one line. A chain and a prompt loop write no file of
 * their own, and a loop that has not fired yet names nothing.
 */
function outputNotice(task: Task): string {
  if (task.kind === "process") return `output: ${task.outputPath}`;
  if (task.kind === "cmd-loop") {
    return task.lastOutputPath === undefined ? "no fire yet" : `output: ${task.lastOutputPath}`;
  }
  if (task.kind === "chain") {
    return "a chain writes no output of its own; each step has its own file";
  }
  return "a loop writes no output file";
}
