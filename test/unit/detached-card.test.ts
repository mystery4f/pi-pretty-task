/**
 * The detach card: what the user keeps in the scrollback after a command was
 * handed to the background. It is a session entry, so it survives a reload and
 * never enters the model's context — the tool result already told the model.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { describe, expect, it } from "vitest";
import { defaultShortcuts } from "../../src/tasks/base/shortcut.js";
import { detachReason } from "../../src/tasks/process/foreground.js";
import {
  type DetachedTaskDetails,
  detachedCardRenderer,
  TASK_DETACHED_ENTRY_TYPE,
} from "../../src/ui/notification.js";
import { createHarness, plainTheme } from "../support/extension-harness.js";

const TURN = { cwd: process.cwd(), sessionId: "session-detached-card" };

/** The keys a default load binds: the card names the release key, so tests name it too. */
const SHORTCUTS = defaultShortcuts(process.platform);

/** Draw one card exactly as pi draws an entry, with a theme that draws text as given. */
function drawLines(data: DetachedTaskDetails | undefined, width = 80): string[] {
  const component = detachedCardRenderer(SHORTCUTS.release)(
    { type: "custom", customType: TASK_DETACHED_ENTRY_TYPE, data } as never,
    { expanded: false, keyText: () => "", keyHint: () => "" } as never,
    plainTheme(),
  );
  // A Text component pads every line to the render width; the padding is not content.
  return component === undefined ? [] : component.render(width).map((line) => line.trimEnd());
}

function draw(data: DetachedTaskDetails | undefined, width = 80): string {
  return drawLines(data, width).join("\n");
}

/** One drawn line, or the empty string when the card is shorter than the index expects. */
function lineAt(lines: readonly string[], index: number): string {
  return lines[index] ?? "";
}

describe("the detach card", () => {
  it("is registered as a session entry, so a reload still draws it", () => {
    const harness = createHarness(TURN, { now: () => 0 });
    expect(harness.entryRendererTypes).toContain(TASK_DETACHED_ENTRY_TYPE);
    // Not a message renderer: a message would be one more thing in the model's context.
    expect(harness.rendererTypes).not.toContain(TASK_DETACHED_ENTRY_TYPE);
  });

  it("frames the card, with the record on its top edge and the brand at the end", () => {
    const lines = drawLines({ id: "bg-nkrja", trigger: "shortcut", afterSeconds: 40 });
    // The frame is the renderer's own: the host adds one Spacer above and no border.
    expect(lines[0]).toMatch(/^╭─ bg-nkrja /);
    expect(lines[0]).toContain("▣ pretty-task");
    expect(lines[0]?.endsWith("╮")).toBe(true);
    expect(lines.at(-1)).toBe(`╰${"─".repeat(78)}╯`);
    // Every row is the full card width, so the right border lines up.
    for (const line of lines) expect(visibleWidth(line)).toBe(80);
  });

  it("draws the record, the ending and how long it held, from the entry's data", () => {
    const lines = drawLines({ id: "bg-nkrja", trigger: "shortcut", afterSeconds: 40 });
    expect(lineAt(lines, 0)).toContain("bg-nkrja");
    const status = lineAt(lines, 1);
    expect(status).toContain("↪ detached");
    expect(status).toContain("held 40.0s");
    // The clause is the one the tool result carried: one trigger, one wording.
    expect(lineAt(lines, 3)).toContain(
      detachReason({ trigger: "shortcut", afterSeconds: 40 }, SHORTCUTS.release),
    );
    expect(lineAt(lines, 3)).toContain("ctrl+shift+b");
    expect(lineAt(lines, 5)).toContain("pretty_task_bg_logs id=bg-nkrja");
    expect(lineAt(lines, 6)).toContain("pretty_task_bg_kill id=bg-nkrja");
  });

  it("names the deadline rather than the key when the timeout moved it", () => {
    const card = draw({ id: "bg-12", trigger: "timeout", afterSeconds: 91 });
    expect(card).toContain("held the front for 91s");
    expect(card).toContain("foreground timeout");
    expect(card).toContain("held 1m 31s");
    expect(card).not.toContain("ctrl+shift+b");
  });

  it("says the session was shutting down when that was the trigger", () => {
    const card = draw({ id: "bg-13", trigger: "shutdown", afterSeconds: 3 });
    expect(card).toContain("the session is shutting down");
    expect(card).not.toContain("ctrl+shift+b");
  });

  it("draws nothing when the entry carries no data", () => {
    expect(draw(undefined)).toBe("");
    const harness = createHarness(TURN, { now: () => 0 });
    expect(harness.renderEntry(TASK_DETACHED_ENTRY_TYPE, undefined)).toBe("");
  });

  it("keeps every line plain text and inside the frame at 40, 80 and 120 columns", () => {
    // plainTheme draws exactly what it is given: a colour leaking into the string
    // would show here as an escape, and a line wider than the card would push the
    // right border out of line.
    const card = { id: "bg-nkrja", trigger: "shortcut", afterSeconds: 40 } as const;
    const collapsed = (lines: readonly string[]): string =>
      lines.join(" ").replaceAll(/─+/g, "─").replaceAll(/\s+/g, " ").trim();
    const wide = drawLines(card, 120);
    for (const width of [40, 80, 120]) {
      const lines = drawLines(card, width);
      for (const line of lines) {
        // The reset sequences a truncated line carries are the terminal's, not a
        // colour leaking in: the visible text stays plain and inside the frame.
        expect(stripTerminalSequences(line)).not.toContain("<");
        expect(visibleWidth(line)).toBe(Math.min(width, 100));
        expect(stripTerminalSequences(line)).toMatch(/^[╭│╰]/);
      }
      // 80 and 120 hold the same text; only the padding differs.
      if (width >= 80) expect(collapsed(lines)).toBe(collapsed(wide));
    }
  });
});
