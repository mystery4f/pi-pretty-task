/**
 * The panel's keyboard, one dispatch for every view.
 *
 * A key press arrives as one string and leaves as a call on the panel: this
 * module reads the key and names the intent — move the cursor, open a page, ask
 * the store for a stop — and the panel decides what that intent does to its
 * state. It paints nothing and formats nothing. The three views share one key
 * model (ADR-0012), so the mode dispatch lives in `handlePanelInput` and each
 * view keeps only the keys that make sense in it.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { matchesKey } from "@earendil-works/pi-tui";
import { rerunSelected, showOutputPath, stopAll, stopSelected } from "./actions.js";
import { pageKey } from "./keys.js";
import { PAGE_KINDS } from "./kinds.js";
import { listWindowFor } from "./list-window.js";
import { pastedQuery, typedQuery } from "./query.js";
import { sourceHistoryWindow } from "./source-detail.js";
import type { TasksPanel } from "./tasks-panel.js";

/** Rows one PageUp/PageDown press moves on the settings page. */
const SETTINGS_PAGE_ROWS = 8;

export function handlePanelInput(panel: TasksPanel, data: string): void {
  if (panel.mode === "settings") {
    handleSettingsInput(panel, data);
    return;
  }
  if (matchesKey(data, "alt+q")) {
    // Leaving search keeps the query, which the header goes on showing; a second
    // press closes the panel, exactly as `x` does.
    if (panel.mode === "list" && panel.searching) {
      panel.endSearch();
      return;
    }
    panel.done();
    return;
  }
  // `1`, `2`, `3` and `tab` pick a page from any view, search mode included:
  // a page key is never a character a query wanted. All three pages share this
  // one keyboard model (ADR-0012), so the keys sit above the mode dispatch.
  if (!panel.searching && panel.mode !== "source") {
    const page = pageKey(data, panel.tab);
    if (page !== undefined) {
      panel.selectPage(page);
      return;
    }
  }
  // `x` closes from the list only: a detail view is left with alt+q (or ←), and a
  // character typed into a query is never a command.
  if (data === "x" && panel.mode === "list" && !panel.searching) {
    panel.done();
    return;
  }
  if (panel.mode === "source") handleSourceInput(panel, data);
  else if (panel.mode === "iteration") {
    const row = panel.detailRow();
    if (row !== undefined) PAGE_KINDS[row.task.kind].iterationInput?.(panel, data);
  } else if (panel.mode === "detail") handleDetailInput(panel, data);
  else if (panel.searching) handleSearchInput(panel, data);
  else handleListInput(panel, data);
}

function handleSettingsInput(panel: TasksPanel, data: string): void {
  if (panel.settingsEditing) {
    if (matchesKey(data, "escape") || matchesKey(data, "alt+q")) {
      panel.cancelSettingEdit();
      return;
    }
    if (matchesKey(data, "alt+r")) {
      // Reset works while editing too: the draft is discarded and the key is deleted
      // from the target file, so no separate Esc is needed (ADR-0047).
      panel.resetSelectedSetting();
      return;
    }
    if (matchesKey(data, "enter")) {
      panel.commitSettingEdit();
      return;
    }
    if (panel.settingsCapturing) {
      // A capture takes the very next press as the value, whatever character it is.
      panel.captureShortcutKey(data);
      return;
    }
    if (data === "\x7f" || data === "\b") {
      panel.enterSettingsDraft(panel.settingsDraft.slice(0, -1));
      return;
    }
    const pasted = pastedQuery(data);
    if (pasted !== undefined) {
      panel.enterSettingsDraft(`${panel.settingsDraft}${pasted}`);
      return;
    }
    const typed = typedQuery(data);
    if (typed !== undefined) panel.enterSettingsDraft(`${panel.settingsDraft}${typed}`);
    return;
  }
  if (matchesKey(data, "alt+q")) {
    panel.done();
    return;
  }
  if (matchesKey(data, "left") || matchesKey(data, "escape")) {
    panel.closeSettings();
    return;
  }
  // The tab bar and the target file keep their own keys, because a printable character
  // is always search text on this page (ADR-0047). `t`, `d`, `1`, `2`, `3` and `s` are
  // therefore no longer commands here: they used to be, which is the ADR-0029 修订.
  if (matchesKey(data, "tab")) {
    panel.switchSettingsTab(1);
    return;
  }
  if (matchesKey(data, "shift+tab")) {
    panel.switchSettingsTab(-1);
    return;
  }
  if (matchesKey(data, "ctrl+t")) {
    panel.toggleSettingsScope();
    return;
  }
  if (matchesKey(data, "up")) {
    panel.moveSettingsCursor(-1);
    return;
  }
  if (matchesKey(data, "down")) {
    panel.moveSettingsCursor(1);
    return;
  }
  if (matchesKey(data, "pageUp")) {
    panel.moveSettingsCursor(-SETTINGS_PAGE_ROWS);
    return;
  }
  if (matchesKey(data, "pageDown")) {
    panel.moveSettingsCursor(SETTINGS_PAGE_ROWS);
    return;
  }
  if (matchesKey(data, "enter")) {
    panel.activateSelectedSetting();
    return;
  }
  if (matchesKey(data, "alt+r")) {
    panel.resetSelectedSetting();
    return;
  }
  if (data === "\x7f" || data === "\b") {
    panel.enterSettingsQuery(panel.settingsQuery.slice(0, -1));
    return;
  }
  if (data === "\x15") {
    // `ctrl+u` empties the query, the way the shell does.
    panel.enterSettingsQuery("");
    return;
  }
  const pasted = pastedQuery(data);
  if (pasted !== undefined) {
    panel.enterSettingsQuery(`${panel.settingsQuery}${pasted}`);
    return;
  }
  const typed = typedQuery(data);
  if (typed !== undefined) panel.enterSettingsQuery(`${panel.settingsQuery}${typed}`);
}

function handleListInput(panel: TasksPanel, data: string): void {
  if (data === "/") {
    panel.beginSearch();
    return;
  }
  if (data === "s") {
    panel.openSettings();
    return;
  }
  if (matchesKey(data, "up")) {
    panel.moveCursor(-1);
    return;
  }
  if (matchesKey(data, "down")) {
    panel.moveCursor(1);
    return;
  }
  if (matchesKey(data, "pageUp")) {
    panel.moveCursor(-listWindowFor(panel).rows);
    return;
  }
  if (matchesKey(data, "pageDown")) {
    panel.moveCursor(listWindowFor(panel).rows);
    return;
  }
  if (matchesKey(data, "enter") || matchesKey(data, "right")) {
    panel.openPage();
    return;
  }
  if (data === "k") stopSelected(panel);
  if (data === "a") stopAll(panel);
  if (data === "f") panel.cycleFilter();
  if (data === "o") panel.toggleOthers();
  if (data === "w") panel.openSource();
  if (data === "R") rerunSelected(panel);
  if (data === "c") showOutputPath(panel);
}
function handleSearchInput(panel: TasksPanel, data: string): void {
  if (data === "\x7f" || data === "\b") {
    panel.enterQuery(panel.query.slice(0, -1));
    return;
  }
  const pasted = pastedQuery(data);
  if (pasted !== undefined) {
    panel.enterQuery(`${panel.query}${pasted}`);
    return;
  }
  const typed = typedQuery(data);
  if (typed !== undefined) panel.enterQuery(`${panel.query}${typed}`);
}

function handleDetailInput(panel: TasksPanel, data: string): void {
  const row = panel.detailRow();
  if (row === undefined) return;
  PAGE_KINDS[row.task.kind].input(panel, data);
}

function handleSourceInput(panel: TasksPanel, data: string): void {
  if (matchesKey(data, "left") || matchesKey(data, "escape")) {
    panel.backToList();
    return;
  }
  if (matchesKey(data, "tab")) {
    panel.switchSource(1);
    return;
  }
  if (matchesKey(data, "shift+tab")) {
    panel.switchSource(-1);
    return;
  }
  if (matchesKey(data, "up")) {
    panel.scrollSource(-1);
    return;
  }
  if (matchesKey(data, "down")) {
    panel.scrollSource(1);
    return;
  }
  if (matchesKey(data, "pageUp")) {
    panel.scrollSource(-sourceHistoryWindow(panel));
    return;
  }
  if (matchesKey(data, "pageDown")) {
    panel.scrollSource(sourceHistoryWindow(panel));
  }
}

/** A process detail scrolls its output; a loop detail walks its iterations instead. */
/** Walk the newest-first fire list, keeping the selected row on screen. */
/** Enter on a fire: its process record, or a notice when it never ran. */
/** The iteration view scrolls the turn's calls; the left arrow goes back to the loop. */
/** Walk the newest-first iteration list, keeping the selected row on screen. */
/** `a` stops every row the list shows, one store call at a time. */
/** `R` runs the selected command again; the old row stays as its own record. */
/** `c` puts the output path where it can be read, since the panel cannot copy it. */
/**
 * Where a task's output goes, in one line. A chain and a prompt loop write no file of
 * their own, and a loop that has not fired yet names nothing.
 */
