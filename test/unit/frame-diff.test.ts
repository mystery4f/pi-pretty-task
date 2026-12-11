import { describe, expect, it } from "vitest";

import { diffFrameText, formatFrameDiff } from "../../scripts/preview/frame-diff.mjs";

/** The dump shape `formatFrames` writes: a header carrying the row count, then that many rows. */
function dump(frames: readonly { label: string; lines: readonly string[] }[]): string {
  const out = [""];
  for (const frame of frames) {
    out.push(`===== ${frame.label} (${String(frame.lines.length)} rows) =====`);
    out.push(...frame.lines);
  }
  return `${out.join("\n")}\n`;
}

describe("frame-text diff", () => {
  it("reports nothing when the dumps match", () => {
    const before = dump([{ label: "list", lines: ["a", "b"] }]);

    const diff = diffFrameText(before, before);

    expect(diff).toEqual({ changed: [], added: [], removed: [] });
  });

  it("names the frame whose text changed", () => {
    const before = dump([
      { label: "list", lines: ["a", "b"] },
      { label: "cards", lines: ["one"] },
    ]);
    const after = dump([
      { label: "list", lines: ["a", "b"] },
      { label: "cards", lines: ["two"] },
    ]);

    expect(diffFrameText(before, after).changed).toEqual(["cards"]);
  });

  it("names every changed frame, not only the first", () => {
    const before = dump([
      { label: "list", lines: ["a"] },
      { label: "tail", lines: ["b"] },
      { label: "settings", lines: ["c"] },
    ]);
    const after = dump([
      { label: "list", lines: ["a"] },
      { label: "tail", lines: ["B"] },
      { label: "settings", lines: ["c", "d"] },
    ]);

    const diff = diffFrameText(before, after);

    expect(diff.changed).toEqual(["tail", "settings"]);
  });

  it("reports an added frame and a removed frame separately", () => {
    const before = dump([
      { label: "list", lines: ["a"] },
      { label: "old", lines: ["gone"] },
    ]);
    const after = dump([
      { label: "list", lines: ["a"] },
      { label: "new", lines: ["here"] },
    ]);

    expect(diffFrameText(before, after)).toEqual({
      changed: [],
      added: ["new"],
      removed: ["old"],
    });
  });

  it("keeps blank rows inside a frame significant", () => {
    const before = dump([{ label: "list", lines: ["a", "", "b"] }]);
    const after = dump([{ label: "list", lines: ["a", "b"] }]);

    expect(diffFrameText(before, after).changed).toEqual(["list"]);
  });

  it("formats every differing label for the gate's error text", () => {
    const text = formatFrameDiff({
      changed: ["tail", "settings"],
      added: ["new"],
      removed: ["old"],
    });

    expect(text).toContain("tail, settings");
    expect(text).toContain("new");
    expect(text).toContain("old");
  });
});
