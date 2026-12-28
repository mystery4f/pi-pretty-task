/**
 * The footer and the page keys: what the panel offers to press, and the tab
 * keys that switch the list under it.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { matchesKey, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { PANEL_TABS, type PanelTab, TAB_KEY } from "./model.js";

/**
 * The list's keys, widest first (ADR-0012): one model, three lists. A narrow
 * terminal takes a shorter variant whole rather than a cut-off one, so a reader
 * near the right edge never meets half a key (ticket #34).
 */
export const LIST_KEYS: readonly string[] = [
  "↑/↓ · Enter logs · k stop · w source · f filter · o others · 1/2/3 tabs · / search · R rerun · a stop all · s settings · alt+q close",
  "↑/↓ · Enter logs · k stop · w source · f filter · o others · 1/2/3 · / search · R rerun · s settings · alt+q close",
  "↑/↓ · Enter logs · k stop · w source · f filter · / search · s settings · alt+q close",
  "↑/↓ · Enter · k stop · s · alt+q close",
];

/** The keys under a source detail, widest first. */
export const SOURCE_KEYS: readonly string[] = [
  "↑/↓ PgUp/PgDn scroll · Tab/Shift+Tab source · ←/Esc back · alt+q close",
  "↑/↓ scroll · Tab source · ← back · alt+q close",
  "↑/↓ · Tab · ← back · alt+q",
];

/** The keys under a process detail, widest first, for the same reason as `LIST_KEYS`. */
export const PROCESS_KEYS: readonly string[] = [
  "↑/↓ scroll · r follow · ← list · k stop · R rerun · c path · S save as template · alt+q close",
  "↑/↓ scroll · r follow · ← list · k stop · R rerun · c · alt+q",
  "↑/↓ · r follow · ← list · k stop · alt+q",
];

/** The keys under the settings page, widest first (ADR-0047). */
export const SETTINGS_KEYS: readonly string[] = [
  "type to search · ↑/↓ · Enter edit/toggle · alt+r reset · Tab tabs · ctrl+t target · ←/Esc back · alt+q close",
  "type to search · ↑/↓ · Enter edit · alt+r reset · Tab tabs · ctrl+t target · Esc back",
  "↑/↓ · Enter edit · alt+r reset · Tab tabs · Esc back",
];

/** The keys under the settings page's TEMPLATES tab. */
export const SETTINGS_TEMPLATE_KEYS: readonly string[] = [
  "type to search · ↑/↓ · alt+r removes template · Tab tabs · ctrl+t target · ←/Esc back",
  "↑/↓ · alt+r remove · Tab tab · ctrl+t target · Esc back",
  "↑/↓ · alt+r remove · Tab tab · Esc back",
];

/** The keys while recording a shortcut key from the next press (ADR-0039). */
export const SETTINGS_CAPTURE_KEYS: readonly string[] = [
  "press a key · Enter save · Esc cancel",
  "press a key · Enter save · Esc",
];

/** The keys while typing an inline setting value in the settings view. */
export const SETTINGS_EDIT_KEYS: readonly string[] = [
  "type value · Enter save · alt+r reset · Esc/alt+q cancel",
  "type · Enter save · alt+r reset · Esc cancel",
];

/**
 * The footer that fits the room, taken whole: the first candidate that fits wins,
 * and only when none does is the shortest cut. Cutting the long one instead would
 * leave a reader with `alt+q clo` and the border a column off.
 */
export function fittedFooter(candidates: readonly string[], room: number): string {
  const fit = candidates.find((candidate) => visibleWidth(candidate) <= room);
  if (fit !== undefined) return fit;
  const shortest = candidates.at(-1) ?? "";
  return truncateToWidth(shortest, Math.max(1, room), "…", false);
}

export function pad(text: string, width: number): string {
  // Width is pixels, not code units: a CJK or emoji name must not shift the columns.
  const used = visibleWidth(text);
  return used >= width ? truncateToWidth(text, width, "", false) : text + " ".repeat(width - used);
}

/**
 * The page a keypress asks for: `1`, `2`, `3` name one directly and `tab` walks from
 * the open page to the next, wrapping after the last (ADR-0012). Everything else
 * returns `undefined` and stays a row key.
 */
export function pageKey(data: string, current: PanelTab): PanelTab | undefined {
  const named = TAB_KEY.get(data);
  if (named !== undefined) return named;
  if (matchesKey(data, "tab")) {
    const index = PANEL_TABS.indexOf(current);
    return PANEL_TABS[(index + 1) % PANEL_TABS.length] ?? "processes";
  }
  return undefined;
}
