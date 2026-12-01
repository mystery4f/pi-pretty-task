/**
 * The frame every page is drawn in: a border, a tinted title band, the body,
 * then the keys. Pure drawing over the theme — the panel only hands it the
 * width so a line never has to be measured twice.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

/**
 * The box the whole panel lives in: a border, a tinted title band carrying the
 * counts, the body, then the keys. It mirrors the panel this plugin replaces so
 * the eye lands in the same place; colours still come from theme tokens.
 */
export function frame(
  theme: Theme,
  title: string,
  subtitle: string,
  body: string[],
  footer: string,
  width: number,
): string[] {
  const inner = Math.max(1, width - 2);
  const edge = (glyph: string): string => theme.fg("borderAccent", glyph);
  // The frame is the one place the panel's width is guaranteed: whatever a caller
  // hands it — a cell that already padded itself, a field value, a footer no
  // candidate could shorten — every line leaves here exactly `inner` columns wide.
  // A line that would not fit is cut with an ellipsis rather than pushing the
  // border right (ADR-0017); colouring happens before this, and the cut counts
  // only the columns a reader sees.
  const fitted = (text: string, room: number): string =>
    visibleWidth(text) > room ? truncateToWidth(text, room, "…", false) : text;
  const padded = (text: string, room: number): string => {
    const fit = fitted(text, room);
    return fit + " ".repeat(Math.max(0, room - visibleWidth(fit)));
  };
  const band = (text: string): string =>
    theme.bg("selectedBg", theme.fg("accent", padded(text, inner)));
  const row = (content = ""): string => `${edge("│")}${padded(content, inner)}${edge("│")}`;

  const lines = [
    edge(`╭${"─".repeat(inner)}╮`),
    row(band(` ${title}`)),
    row(band(` ${subtitle}`)),
    row(),
  ];
  for (const line of body) lines.push(row(line));
  lines.push(row(), row(theme.fg("dim", ` ${footer}`)));
  lines.push(edge(`╰${"─".repeat(inner)}╯`));
  return lines;
}
