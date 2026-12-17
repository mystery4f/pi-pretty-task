/**
 * Fix the panel to the height it promised: pages budget their own rows, and any
 * page that draws fewer lines gets blank framed rows above the footer so the
 * editor dock never jumps when switching pages or when the task list shrinks.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { Theme } from "@earendil-works/pi-coding-agent";

export function padPanelHeight(
  lines: readonly string[],
  target: number,
  theme: Theme,
  width: number,
): string[] {
  if (lines.length >= target) return [...lines];
  const inner = Math.max(1, width - 2);
  const edge = theme.fg("borderAccent", "│");
  const emptyRow = `${edge}${" ".repeat(inner)}${edge}`;
  const insertAt = Math.max(0, lines.length - 2);
  const fill = Array.from({ length: target - lines.length }, () => emptyRow);
  return [...lines.slice(0, insertAt), ...fill, ...lines.slice(insertAt)];
}
