/**
 * The card every session message is drawn in: one rounded frame, the subject on
 * its top edge, the brand at the right end. These tests read it structurally —
 * the frame widths, the alignment, and what survives a narrow terminal — because
 * the grammar itself belongs to the four renderers that fill it.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { Theme } from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { describe, expect, it } from "vitest";
import { type CardSpec, cardComponent, MAX_CARD_WIDTH } from "../../src/ui/card.js";
import { plainTheme } from "../support/extension-harness.js";

const THEME = plainTheme();

/** One card with every slot filled: the shape all four renderers produce. */
const SPEC = {
  title: "sleep 1s 测试",
  status: { label: "● completed", colour: "success", id: "bg-uqn9o", meta: ["process", "1.1s"] },
  body: ["done"],
  hints: ["read: pretty_task_bg_logs id=bg-uqn9o"],
} satisfies CardSpec;

function draw(width: number, spec: CardSpec = SPEC): string[] {
  return [...cardComponent(spec, THEME).render(width)];
}

describe("the session card", () => {
  it("draws one frame around every line and carries the title and the brand", () => {
    const lines = draw(80);
    for (const line of lines) expect(stripTerminalSequences(line)).toMatch(/^[╭│╰]/);
    expect(lines[0]).toContain("sleep 1s 测试");
    expect(lines[0]).toContain("▣ pretty-task");
    expect(lines.at(-1)?.[0]).toBe("╰");
  });

  it("keeps every row the same visible width, so the right border lines up", () => {
    for (const width of [40, 80, 120]) {
      const expected = Math.min(width, MAX_CARD_WIDTH);
      for (const line of draw(width)) expect(visibleWidth(line)).toBe(expected);
    }
  });

  it("stops growing at MAX_CARD_WIDTH on a wide terminal", () => {
    expect(visibleWidth(draw(160)[0] ?? "")).toBe(MAX_CARD_WIDTH);
  });

  it("cuts a long title on its own row before it moves the frame", () => {
    const wide = draw(60, { ...SPEC, title: "a".repeat(120) });
    expect(wide[0]).toContain("…");
    expect(visibleWidth(wide[0] ?? "")).toBe(60);
    expect(wide[0]).toContain("▣ pretty-task");
  });

  it("draws a gap before the body and before the hints, and none when they are absent", () => {
    const full = stripThemes(draw(60));
    expect(full[2]).toBe("");
    const bare = stripThemes([
      ...cardComponent(
        { title: "bg-1", status: { label: "● running", colour: "accent" } },
        THEME,
      ).render(60),
    ]);
    expect(bare).toHaveLength(3);
  });

  it("draws card text in `text` rather than `muted`, since the host paints customMessageBg", () => {
    const painted: Array<{ colour: string; text: string }> = [];
    const record = (colour: string, text: string): string => {
      painted.push({ colour, text });
      return text;
    };
    const theme = { fg: record, bold: (text: string) => text } as unknown as Theme;
    cardComponent(SPEC, theme).render(80);

    expect(painted.filter((stroke) => stroke.text === SPEC.title)).toEqual([
      { colour: "text", text: SPEC.title },
    ]);
    expect(painted.find((stroke) => stroke.text === SPEC.hints[0])?.colour).toBe("text");
    expect(painted.filter((stroke) => stroke.colour === "muted")).toEqual([]);
  });
});

/** The card's own text, with the frame kept and the padding dropped. */
function stripThemes(lines: readonly string[]): string[] {
  return lines.map((line) => stripTerminalSequences(line).slice(1, -1).trim());
}
