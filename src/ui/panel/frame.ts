/**
 * The unboxed page header and footer every detail and settings page shares: a short
 * accent bar beside the title, a muted subtitle, the body, then the keys. No outer
 * border or title band; pure drawing over the theme so a line never has to be
 * measured twice.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

/**
 * The page layout: title line, subtitle line, a blank, the body, a blank, and the
 * keys. Every line is fitted to the width, so a caller never has to reason about the
 * frame border and a long value cannot push the panel wider (ADR-0017, ADR-0075).
 */
export function frame(
  theme: Theme,
  title: string,
  subtitle: string,
  body: string[],
  footer: string,
  width: number,
): string[] {
  const fitted = (text: string, room: number): string =>
    visibleWidth(text) > room ? truncateToWidth(text, room, "…", false) : text;
  const titleText = fitted(title, Math.max(1, width - 2));
  const subtitleText = fitted(subtitle, Math.max(1, width - 2));

  const lines = [
    `${theme.fg("accent", "▍")} ${theme.bold(theme.fg("text", titleText))}`,
    `  ${theme.fg("muted", subtitleText)}`,
    "",
  ];
  for (const line of body) lines.push(fitted(line, width));
  lines.push("", fitted(` ${theme.fg("muted", footer)}`, width));
  return lines;
}
