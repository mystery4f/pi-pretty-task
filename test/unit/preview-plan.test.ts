import { describe, expect, it } from "vitest";

import { planPreview } from "../../scripts/preview/preview-plan.mjs";

const shots = [
  { label: "list", out: "preview.png" },
  { label: "detach", out: "preview-detach.png", frame: "detach-card" },
  { label: "settings", out: "preview-settings.png" },
];
const tourLabels = ["session:prompt", "story:open"];

function plan(overrides: Partial<Parameters<typeof planPreview>[0]> = {}) {
  return planPreview({
    shots,
    tourLabels,
    diff: { changed: [], added: [], removed: [] },
    only: undefined,
    all: false,
    missing: new Set(),
    ...overrides,
  });
}

describe("preview image plan", () => {
  it("writes nothing when the frame text matches", () => {
    expect(plan()).toEqual({ shots: [], gif: false });
  });

  it("renders only the still whose frame changed", () => {
    const result = plan({ diff: { changed: ["settings"], added: [], removed: [] } });

    expect(result.shots.map((shot) => shot.label)).toEqual(["settings"]);
    expect(result.gif).toBe(false);
  });

  it("maps a shot to the frame label it renders", () => {
    const result = plan({ diff: { changed: ["detach-card"], added: [], removed: [] } });

    expect(result.shots.map((shot) => shot.label)).toEqual(["detach"]);
  });

  it("rebuilds the animation when a TOUR frame changed", () => {
    const result = plan({ diff: { changed: ["story:open"], added: [], removed: [] } });

    expect(result.shots).toEqual([]);
    expect(result.gif).toBe(true);
  });

  it("leaves the animation alone when only a page outside the TOUR changed", () => {
    const result = plan({ diff: { changed: ["list"], added: [], removed: [] } });

    expect(result.shots.map((shot) => shot.label)).toEqual(["list"]);
    expect(result.gif).toBe(false);
  });

  it("treats a removed frame as a whole-animation change", () => {
    expect(plan({ diff: { changed: [], added: [], removed: ["story:old"] } }).gif).toBe(true);
  });

  it("does not rebuild the animation when only a still frame disappeared", () => {
    expect(plan({ diff: { changed: [], added: [], removed: ["list"] } }).gif).toBe(false);
  });

  it("renders a missing image even when its text did not change", () => {
    const result = plan({ missing: new Set(["preview.png", "preview.gif"]) });

    expect(result.shots.map((shot) => shot.label)).toEqual(["list"]);
    expect(result.gif).toBe(true);
  });

  it("--only narrows to one still", () => {
    expect(plan({ only: "settings" })).toEqual({
      shots: [shots[2]],
      gif: false,
    });
  });

  it("--only preview.gif writes only the animation", () => {
    expect(plan({ only: "preview.gif" })).toEqual({ shots: [], gif: true });
  });

  it("--all renders every image", () => {
    expect(plan({ all: true })).toEqual({ shots, gif: true });
  });

  it("renders everything when no committed baseline exists", () => {
    expect(plan({ diff: null })).toEqual({ shots, gif: true });
  });
});
