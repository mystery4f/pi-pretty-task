/**
 * The one card every session message is drawn in: the rounded frame, the subject
 * in its top edge, and the brand at its right end. A card is the message's whole
 * surface, so a transcript row that keeps one reads as one thing.
 *
 * Width is the viewport's, not a constant: a card wider than `MAX_CARD_WIDTH`
 * reads as a wall in a wide terminal, so the frame stops there and stays aligned
 * with the panel above it.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import type { Theme, ThemeColor } from "@earendil-works/pi-coding-agent";
import { type Component, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

/** The widest a card grows; past this the frame stops spreading. */
export const MAX_CARD_WIDTH = 100;

/** Narrower than this and the frame costs more than the content it holds. */
const MIN_CARD_WIDTH = 36;

/** The one status line a card opens with: an ending, its record and its facts. */
export interface CardStatus {
  /** The ending's own words and glyph (`● completed`, `⚑ signalled`), in `colour`. */
  readonly label: string;
  readonly colour: ThemeColor;
  readonly id?: string;
  readonly meta?: readonly string[];
}

/** What one card says, before any of it is measured. */
export interface CardSpec {
  /** The subject, drawn in the top edge: a task's or loop's name, or a record id. */
  readonly title: string;
  readonly status: CardStatus;
  /** Body lines, already themed; a blank line is a deliberate gap. */
  readonly body?: readonly string[];
  /** Action hints, one call per line, drawn after a gap. */
  readonly hints?: readonly string[];
}

/**
 * Draws one card. A component rather than a `Text` because the top edge has to
 * be measured against the viewport before the title and the brand are placed.
 */
export function cardComponent(spec: CardSpec, theme: Theme): Component {
  return {
    // Nothing is cached: every render measures the spec afresh, so a theme change
    // needs no invalidation pass.
    invalidate(): void {},
    // Mutable on purpose: the pinned pi-tui types render as `string[]` in CI.
    render(width: number): string[] {
      const total = Math.max(MIN_CARD_WIDTH, Math.min(width, MAX_CARD_WIDTH));
      const room = total - 4;
      const frame = (text: string): string => theme.fg("borderAccent", text);
      const lines: string[] = [topEdge(spec.title, total, frame, theme)];
      lines.push(row(statusLine(spec.status, theme), room, frame));
      const body = spec.body ?? [];
      const hints = spec.hints ?? [];
      if (body.length > 0) lines.push(row("", room, frame));
      for (const line of body) lines.push(row(line, room, frame));
      if (hints.length > 0) {
        lines.push(row("", room, frame));
        for (const hint of hints) lines.push(row(theme.fg("text", hint), room, frame));
      }
      lines.push(frame(`╰${"─".repeat(total - 2)}╯`));
      return lines;
    },
  };
}

/** The top edge: the subject in `text`, the brand and dashes in the frame's colour. */
function topEdge(
  title: string,
  total: number,
  frame: (text: string) => string,
  theme: Theme,
): string {
  const lead = "╭─ ";
  const brand = `▣ pretty-task`;
  const tail = " ─╮";
  const fixed = visibleWidth(lead) + visibleWidth(tail);
  // A narrow terminal loses the brand before it loses the name of the thing.
  if (total - fixed - visibleWidth(brand) - 2 < 4) {
    const room = Math.max(1, total - fixed - 2);
    const fitted = truncateToWidth(title, room, "…", false);
    const dashes = total - fixed - visibleWidth(fitted) - 2;
    return (
      frame(lead) +
      theme.bold(theme.fg("text", fitted)) +
      frame("─".repeat(Math.max(0, dashes))) +
      frame(tail)
    );
  }
  const room = total - fixed - visibleWidth(brand) - 2;
  const fitted = truncateToWidth(title, room, "…", false);
  const dashes = room - visibleWidth(fitted);
  return (
    frame(lead) +
    theme.bold(theme.fg("text", fitted)) +
    frame(" ") +
    frame("─".repeat(Math.max(0, dashes))) +
    frame(` ${brand}`) +
    frame(tail)
  );
}

/** One body row: the frame, a rum of padding, and the line cut to fit it. */
function row(line: string, room: number, frame: (text: string) => string): string {
  const cut = truncateToWidth(line, room, "…", false);
  const padding = room - visibleWidth(cut);
  return `${frame("│")} ${cut}${" ".repeat(Math.max(0, padding))} ${frame("│")}`;
}

/** The opening row: the ending in its colour, the record, then its facts. */
function statusLine(status: CardStatus, theme: Theme): string {
  let line = theme.bold(theme.fg(status.colour, status.label));
  if (status.id !== undefined) line += `  ${theme.fg("text", status.id)}`;
  const meta = status.meta ?? [];
  if (meta.length > 0) line += ` ${theme.fg("text", `· ${meta.join(" · ")}`)}`;
  return line;
}
