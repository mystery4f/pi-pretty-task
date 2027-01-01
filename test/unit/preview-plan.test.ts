import { describe, expect, it } from "vitest";

import { planPreview } from "../../scripts/preview/preview-plan.mjs";

const shots = [
  { label: "list", out: "preview.png" },
  { label: "detach", out: "preview-detach.png", frame: "detach-card" },
  { label: "settings", out: "preview-settings.png" },
];
const gifs = [
  { out: "preview.gif", labels: ["session:prompt", "story:open"] },
  { out: "preview-loops.gif", labels: ["iteration:loops", "cmd-loop:open the loop"] },
  { out: "preview-sources.gif", labels: ["sources:builtin"] },
];

function plan(overrides: Partial<Parameters<typeof planPreview>[0]> = {}) {
  return planPreview({
    shots,
    gifs,
    diff: { changed: [], added: [], removed: [] },
    only: undefined,
    all: false,
    missing: new Set(),
    ...overrides,
  });
}

describe("preview image plan", () => {
  it("writes nothing when the frame text matches", () => {
    expect(plan()).toEqual({ shots: [], gifs: [] });
  });

  it("renders only the still whose frame changed", () => {
    const result = plan({ diff: { changed: ["settings"], added: [], removed: [] } });

    expect(result.shots.map((shot) => shot.label)).toEqual(["settings"]);
    expect(result.gifs).toEqual([]);
  });

  it("maps a shot to the frame label it renders", () => {
    const result = plan({ diff: { changed: ["detach-card"], added: [], removed: [] } });

    expect(result.shots.map((shot) => shot.label)).toEqual(["detach"]);
  });

  it("rebuilds only the animation whose frame changed", () => {
    const main = plan({ diff: { changed: ["story:open"], added: [], removed: [] } });
    expect(main.shots).toEqual([]);
    expect(main.gifs).toEqual(["preview.gif"]);

    const loops = plan({ diff: { changed: ["iteration:loops"], added: [], removed: [] } });
    expect(loops.gifs).toEqual(["preview-loops.gif"]);

    const sources = plan({ diff: { changed: ["sources:builtin"], added: [], removed: [] } });
    expect(sources.gifs).toEqual(["preview-sources.gif"]);
  });

  it("leaves every animation alone when only a page outside them changed", () => {
    const result = plan({ diff: { changed: ["list"], added: [], removed: [] } });

    expect(result.shots.map((shot) => shot.label)).toEqual(["list"]);
    expect(result.gifs).toEqual([]);
  });

  it("treats a removed animation frame as a change to every animation", () => {
    const result = plan({ diff: { changed: [], added: [], removed: ["story:old"] } });
    expect(result.gifs).toEqual(gifs.map((gif) => gif.out));
  });

  it("does not rebuild an animation when only a still frame disappeared", () => {
    expect(plan({ diff: { changed: [], added: [], removed: ["list"] } }).gifs).toEqual([]);
  });

  it("renders a missing image even when its text did not change", () => {
    const result = plan({
      missing: new Set(["preview.png", "preview-loops.gif"]),
    });

    expect(result.shots.map((shot) => shot.label)).toEqual(["list"]);
    expect(result.gifs).toEqual(["preview-loops.gif"]);
  });

  it("--only narrows to one still", () => {
    expect(plan({ only: "settings" })).toEqual({
      shots: [shots[2]],
      gifs: [],
    });
  });

  it("--only names one animation", () => {
    expect(plan({ only: "preview.gif" })).toEqual({ shots: [], gifs: ["preview.gif"] });
    expect(plan({ only: "preview-sources.gif" })).toEqual({
      shots: [],
      gifs: ["preview-sources.gif"],
    });
  });

  it("--all renders every image", () => {
    expect(plan({ all: true })).toEqual({ shots, gifs: gifs.map((gif) => gif.out) });
  });

  it("renders everything when no committed baseline exists", () => {
    expect(plan({ diff: null })).toEqual({ shots, gifs: gifs.map((gif) => gif.out) });
  });
});
