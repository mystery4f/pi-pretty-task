/**
 * The summary widget that stands above the editor while the panel is closed
 * (ADR-0051). It draws the one line inside a rounded frame, and a left click
 * toggles a compact card of recent records in place.
 *
 * Layout mirrors `pi-dual-mem`'s panel widget: a muted frame, one column of
 * margin on each side, text cut to the terminal instead of wrapping. Expanded
 * rows reuse the panel's own kind/exit/badge/number formatting so a record reads
 * the same here as it does in `/pretty-task-tasks`.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { Theme } from "@earendil-works/pi-coding-agent";
import {
  type Component,
  type TuiMouseEvent,
  type TuiMouseEventResult,
  truncateToWidth,
  visibleWidth,
} from "@earendil-works/pi-tui";
import { dotColour, nameColour } from "./panel/format.js";
import { badgeWords, exitText, kindWord, rightText } from "./panel/kinds.js";
import type { PanelTaskView } from "./panel/model.js";
import { mostRecentlyChangedFirst } from "./panel/order.js";
import { STATUS_COLOUR } from "./status-colour.js";

/** The title drawn in the top edge. */
export const SUMMARY_TITLE = "pretty-task";

/** How many records the expanded card lists before counting the rest. */
export const SUMMARY_DETAIL_ROWS = 8;

/** Narrower than this and the frame costs more than the content it holds. */
const MIN_BOX_WIDTH = 6;

const PADDING_X = 1;

/** Expansion kept by the extension so a re-publish keeps the card open. */
export interface SummaryWidgetState {
  expanded: boolean;
  /**
   * What the extension last sent to `setWidget`: `undefined` before the first
   * publish, `null` after clearing the slot, or the folded summary line.
   */
  lastPublished?: string | null;
}

export interface SummaryWidgetOptions {
  /** The folded one-line summary, already worded by `statusLineText`. */
  readonly folded: string;
  /** Records the expanded card lists, in any order. */
  readonly views: readonly PanelTaskView[];
  /** Clock for the numbers on the right; tests pin it. */
  readonly now: () => number;
  /** Read the expansion state kept outside the widget instance. */
  readonly isExpanded: () => boolean;
  /** Toggle the external expansion state and request a repaint. */
  readonly onToggle: () => void;
  readonly theme: Theme;
}

function padTo(text: string, width: number): string {
  const cut = truncateToWidth(text, width, "…", false);
  return `${cut}${" ".repeat(Math.max(0, width - visibleWidth(cut)))}`;
}

function topBorder(width: number, edge: (text: string) => string): string {
  const inner = Math.max(0, width - 2);
  const title = `─ ${SUMMARY_TITLE} `;
  if (visibleWidth(title) <= inner) {
    return edge(`╭${title}${"─".repeat(inner - visibleWidth(title))}╮`);
  }
  return edge(`╭${"─".repeat(inner)}╮`);
}

function bottomBorder(width: number, edge: (text: string) => string): string {
  return edge(`╰${"─".repeat(Math.max(0, width - 2))}╯`);
}

function contentLine(content: string, innerWidth: number, edge: (text: string) => string): string {
  const cut = truncateToWidth(content, innerWidth, "…", false);
  const fill = Math.max(0, innerWidth - visibleWidth(cut));
  return `${edge("│")} ${cut}${" ".repeat(fill)} ${edge("│")}`;
}

/** Pad and clip raw lines to exactly the terminal width. */
export function padWidgetLines(rawLines: readonly string[], width: number): string[] {
  if (!Number.isFinite(width) || width < 1) return [""];
  const safeWidth = Math.max(1, Math.floor(width));
  const paddingX = Math.min(PADDING_X, Math.max(0, Math.floor((safeWidth - 1) / 2)));
  const contentWidth = Math.max(1, safeWidth - paddingX * 2);
  const margin = " ".repeat(paddingX);
  const lines = rawLines.length === 0 ? [""] : rawLines;
  return lines.map((raw) => {
    const normalized = raw.replace(/\t/g, "   ");
    const content = truncateToWidth(normalized, contentWidth, "…", false);
    const line = `${margin}${content}${margin}`;
    const remaining = Math.max(0, safeWidth - visibleWidth(line));
    return `${line}${" ".repeat(remaining)}`;
  });
}

/** The name column of the detail rows: the longest name, capped to a third of the card. */
function detailNameRoom(views: readonly PanelTaskView[], width: number): number {
  const longest = views.reduce((max, view) => Math.max(max, visibleWidth(view.task.name)), 0);
  return Math.min(longest, Math.max(4, Math.floor(width / 3)));
}

function detailRow(
  view: PanelTaskView,
  now: number,
  width: number,
  nameRoom: number,
  theme: Theme,
): string {
  const task = view.task;
  const namePlain = padTo(task.name, nameRoom);
  const exitPlain = exitText(task);
  const badges = badgeWords(task);
  const badgePlain = badges.map((word) => ` ${word}`).join("");
  const headCells = `● ${namePlain} ${task.id} · ${kindWord(task.kind)} ${task.status}${exitPlain === "" ? "" : ` ${exitPlain}`}${badgePlain}`;
  const head =
    `${theme.fg(dotColour(task), "●")} ${theme.fg(nameColour(task), namePlain)} ` +
    `${theme.fg("muted", task.id)} ${theme.fg("muted", "·")} ${theme.fg("muted", kindWord(task.kind))} ` +
    `${theme.fg(STATUS_COLOUR[task.status], task.status)}` +
    (exitPlain === "" ? "" : theme.fg("muted", ` ${exitPlain}`)) +
    badges.map((word) => theme.fg("warning", ` ${word}`)).join("");
  const room = width - visibleWidth(headCells) - 1;
  const right = room < 1 ? "" : theme.fg("muted", rightText(view, now, room));
  const gap = Math.max(1, width - visibleWidth(headCells) - visibleWidth(right));
  return truncateToWidth(`${head}${" ".repeat(gap)}${right}`, width, "…", false);
}

/** The expanded card's rows: recent records first, capped, then a count of the rest. */
export function formatSummaryDetail(
  views: readonly PanelTaskView[],
  now: number,
  width: number,
  theme: Theme,
): string[] {
  if (width < 1 || views.length === 0) return [];
  const ordered = [...views].sort(mostRecentlyChangedFirst);
  const shown = ordered.slice(0, SUMMARY_DETAIL_ROWS);
  const rest = ordered.length - shown.length;
  const nameRoom = detailNameRoom(shown, width);
  const lines = shown.map((view) => detailRow(view, now, width, nameRoom, theme));
  if (rest > 0) {
    lines.push(
      theme.fg(
        "muted",
        truncateToWidth(`… ${String(rest)} more · /pretty-task-tasks shows all`, width, "…", false),
      ),
    );
  }
  return lines;
}

export class SummaryWidget implements Component {
  constructor(private readonly options: SummaryWidgetOptions) {}

  invalidate(): void {}

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (event.type !== "click" || event.button !== "left") return undefined;
    this.options.onToggle();
    return { handled: true };
  }

  private bodyLines(contentWidth: number): string[] {
    const folded = this.options.theme.fg("muted", this.options.folded);
    if (!this.options.isExpanded()) return [folded];
    return [
      folded,
      ...formatSummaryDetail(
        this.options.views,
        this.options.now(),
        contentWidth,
        this.options.theme,
      ),
    ];
  }

  render(width: number): readonly string[] {
    if (!Number.isFinite(width) || width < 1) return [""];
    const safeWidth = Math.max(1, Math.floor(width));
    const boxWidth = safeWidth - 2;
    if (boxWidth < MIN_BOX_WIDTH) {
      return padWidgetLines(this.bodyLines(Math.max(1, safeWidth - 2)), safeWidth);
    }
    const innerWidth = boxWidth - 4;
    const edge = (text: string): string => this.options.theme.fg("borderAccent", text);
    const lines = [
      topBorder(boxWidth, edge),
      ...this.bodyLines(innerWidth).map((line) => contentLine(line, innerWidth, edge)),
      bottomBorder(boxWidth, edge),
    ];
    return lines.map((line) => ` ${line} `);
  }
}
