/**
 * The preview manifests, in words: `GIFS` decides what plays, and this test keeps
 * the descriptions in the README and `docs/previews.md` saying the same thing in
 * the same order.
 *
 * The bytes and measured layout are checked by `scripts/preview/gif-check.mjs`,
 * which needs the shipped gifs; this file only needs the manifest and docs, so a
 * wrong sentence fails before anything is rendered. `readme-coverage.test.ts` next
 * door compares *sets* of images; this one compares the *order* inside each image.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import * as manifest from "../../scripts/preview/manifest.mjs";
import { GIFS, LIMITS, STILLS, SURFACES, TOUR } from "../../scripts/preview/manifest.mjs";
import { LIST_KEYS, PROCESS_KEYS, SOURCE_KEYS } from "../../src/ui/panel/keys.js";
import { TASKS_SHORTCUT_LABEL } from "../../src/ui/tasks-command.js";

const ROOT = join(import.meta.dirname, "..", "..");
const README = join(ROOT, "README.md");
const PREVIEWS = join(ROOT, "docs", "previews.md");

function lineShowing(text: string, needle: string): { line: string; number: number } {
  const lines = text.split("\n");
  const index = lines.findIndex((line) => line.includes(needle));
  expect(index, `no line mentions ${needle}`).toBeGreaterThanOrEqual(0);
  return { line: lines[index] ?? "", number: index + 1 };
}

function expectOrdered(text: string, needles: readonly string[], where: string): void {
  let previous = -1;
  for (const needle of needles) {
    const at = text.indexOf(needle);
    expect(at, `${where} never says "${needle}"`).toBeGreaterThan(-1);
    expect(at, `${where} puts "${needle}" before the step ahead of it`).toBeGreaterThan(previous);
    previous = at;
  }
}

describe("the preview manifest", () => {
  it("declares every animation once, with captions, marks and positive holds", () => {
    expect(GIFS.length, "there should be a main gif and topic gifs").toBeGreaterThanOrEqual(2);
    expect(GIFS[0]?.out).toBe("preview.gif");
    const outputs = GIFS.map((gif) => gif.out);
    expect(new Set(outputs).size, "two animations write the same file").toBe(outputs.length);
    for (const gif of GIFS) {
      expect(gif.out).toMatch(/^preview(-[a-z]+)?\.gif$/u);
      expect(typeof gif.fixture).toBe("boolean");
      expect(gif.fixture, `${gif.out}: every animation is sample data`).toBe(true);
      expect(gif.frames.length, `${gif.out} has too few frames`).toBeGreaterThanOrEqual(3);
      const labels = gif.frames.map((step) => step.label);
      expect(new Set(labels).size, `${gif.out}: two steps play the same frame`).toBe(labels.length);
      for (const step of gif.frames) {
        expect(step.ms, `${gif.out} ${step.label} holds for no time`).toBeGreaterThan(0);
        expect(Number.isInteger(step.ms), `${gif.out} ${step.label} hold is not whole ms`).toBe(
          true,
        );
        expect(
          step.action.trim().length,
          `${gif.out} ${step.label} has no caption action`,
        ).toBeGreaterThan(0);
        expect(
          step.result.trim().length,
          `${gif.out} ${step.label} has no caption result`,
        ).toBeGreaterThan(0);
        expect(
          step.mark.trim().length,
          `${gif.out} ${step.label} has no README mark`,
        ).toBeGreaterThan(0);
        expect(step.label).toMatch(/^[a-z-]+:.+/u);
        expect(step.hint === undefined || step.hint.trim().length > 0).toBe(true);
      }
    }
  });

  it("keeps every animation inside its target range and the hard ceiling", () => {
    expect(LIMITS.maxLoopMs).toBe(36_000);
    expect(LIMITS.maxBytes).toBe(1024 * 1024);
    for (const gif of GIFS) {
      const loop = gif.frames.reduce((sum, step) => sum + step.ms, 0);
      expect(loop, `${gif.out} is under its target minimum`).toBeGreaterThanOrEqual(gif.minLoopMs);
      expect(loop, `${gif.out} runs past its target maximum`).toBeLessThanOrEqual(gif.targetLoopMs);
      expect(loop, `${gif.out} runs past the hard limit`).toBeLessThanOrEqual(LIMITS.maxLoopMs);
    }
    const main = GIFS[0];
    if (main === undefined) throw new Error("missing main gif");
    const loop = main.frames.reduce((sum, step) => sum + step.ms, 0);
    expect(loop, "the main gif is outside 18–20 s").toBeGreaterThanOrEqual(18_000);
    expect(loop, "the main gif is outside 18–20 s").toBeLessThanOrEqual(20_000);
  });

  it("keeps only two contextual hints per animation instead of a per-frame legend", () => {
    expect("LEGEND" in manifest, "a per-frame legend came back").toBe(false);
    for (const gif of GIFS) {
      const hinted = gif.frames.filter((step) => step.hint !== undefined);
      expect(hinted.length, `${gif.out}: hints belong on the first and last frame only`).toBe(2);
      expect(gif.frames[0]?.hint, `${gif.out}: missing opening hint`).toBeDefined();
      expect(gif.frames.at(-1)?.hint, `${gif.out}: missing closing hint`).toBeDefined();
      for (const middle of gif.frames.slice(1, -1)) {
        expect(middle.hint, `${gif.out}: ${middle.label} should not carry a hint`).toBeUndefined();
      }
    }
    const mainHints = GIFS[0]?.frames.flatMap((step) =>
      step.hint === undefined ? [] : [step.hint],
    );
    const text = mainHints?.join("\n") ?? "";
    expect(text).toContain("ctrl+shift+b");
    expect(text).toContain("Esc");
    expect(text).toContain("/pretty-task-tasks");
    expect(text).toContain(TASKS_SHORTCUT_LABEL);
  });

  it("keeps the README alt text proving each step, in order, for every gif", async () => {
    const readme = await readFile(README, "utf8");
    for (const gif of GIFS) {
      const { line, number } = lineShowing(readme, `docs/${gif.out}`);
      if (gif.out === "preview.gif") {
        expect(number, "the main gif left the top of the README").toBe(12);
      }
      expect(line, `${gif.out} alt is missing the mark "${gif.frames[0]?.mark}"`).toContain("![");
      expectOrdered(
        line,
        gif.frames.map((step) => step.mark),
        `the README alt for ${gif.out}`,
      );
    }
  });

  it("lists each gif's frames in manifest order in docs/previews.md", async () => {
    const previews = await readFile(PREVIEWS, "utf8");
    for (const gif of GIFS) {
      const { line } = lineShowing(previews, `docs/${gif.out}`);
      for (const step of gif.frames) {
        expect(line, `${gif.out} row skips a frame`).toContain(`\`${step.label}\``);
      }
      expectOrdered(
        line,
        gif.frames.map((step) => `\`${step.label}\``),
        `the previews row for ${gif.out}`,
      );
      const loopSeconds = (gif.frames.reduce((sum, step) => sum + step.ms, 0) / 1000).toFixed(1);
      expect(line, `the previews row for ${gif.out} does not say its duration`).toContain(
        `一轮 ${loopSeconds} s`,
      );
    }
  });

  it("shows every declared surface and highlights only real keys", () => {
    const declared = new Set(SURFACES);
    const frames = GIFS.flatMap((gif) => gif.frames);
    const covered = new Set(frames.map((step) => step.surface));
    for (const surface of SURFACES) {
      expect(covered, `${surface} has no frame in any animation`).toContain(surface);
    }
    for (const step of frames) {
      expect(declared, `frame ${step.label} names a surface no one declared`).toContain(
        step.surface,
      );
    }
    const allowed = new Set<string>(["ctrl+shift+b", TASKS_SHORTCUT_LABEL]);
    for (const table of [LIST_KEYS, PROCESS_KEYS, SOURCE_KEYS]) {
      for (const row of table) {
        for (const segment of row.split(" · ")) {
          const token = segment.split(" ")[0] ?? "";
          allowed.add(token);
          for (const part of token.split("/")) allowed.add(part);
        }
      }
    }
    for (const step of frames) {
      if (step.key === "") continue;
      expect(/^\/[a-z]/u.test(step.key), `frame ${step.label} badges a command, not a key`).toBe(
        false,
      );
      expect(
        allowed.has(step.key),
        `frame ${step.label} shows key "${step.key}" no table lists`,
      ).toBe(true);
    }
    expect(TOUR.map((step) => step.key)).toContain(TASKS_SHORTCUT_LABEL);
  });

  it("explains the topic split, every omitted surface and the pipeline in docs/previews.md", async () => {
    const previews = await readFile(PREVIEWS, "utf8");
    for (const omitted of [
      "panel:loops",
      "panel:chain-detail",
      "panel:event-loop",
      "panel:source-detail",
      "notice:finished",
      "status:line",
      "result:blocked",
    ]) {
      expect(previews, `nothing says why ${omitted} is outside the main gif`).toContain(omitted);
    }
    expect(previews).toContain("新功能上线之后");
    expect(previews, "the rule names both exits: a frame here, or a written reason").toContain(
      "不补的理由",
    );
    expect(previews).toContain("demo fixture");
    expect(previews).toContain("manifest.mjs");
    expect(previews).toContain("preview-layout.json");
    expect(previews).toContain("preview:visual");
    expect(previews, "no migration note for removed stills").toContain("preview-iteration.png");
    expect(previews, "no migration note for removed stills").toContain("preview-cmdloop.png");
    expect(previews, "no migration note for removed still").toContain("preview-eventloop.png");
  });

  it("tells one session in the main gif, in the order a person would live it", () => {
    expect(TOUR[0]?.surface, "the tour opens somewhere other than a session").toBe(
      "session:transcript",
    );
    const detach = TOUR.findIndex((step) => step.key === "ctrl+shift+b");
    expect(detach, "nothing in the tour presses the takeover key").toBeGreaterThan(0);
    const firstPanel = TOUR.findIndex((step) => step.surface.startsWith("panel:"));
    expect(firstPanel, "the panel never opens").toBeGreaterThan(detach);
    expect(
      TOUR.some((step) => step.surface === "panel:filter"),
      "no filter frame",
    ).toBe(true);
    expect(
      TOUR.some((step) => step.surface === "panel:search"),
      "no search frame",
    ).toBe(true);
  });

  it("quotes a captured store for the main gif's task records", async () => {
    const record = await readFile(join(ROOT, "scripts", "preview", "record.mjs"), "utf8");
    expect(record, "record.mjs builds the main gif from the invented fixtures").not.toContain(
      'from "./fixtures.mjs"',
    );
    const shell = await readFile(join(ROOT, "scripts", "preview", "pi-shell.mjs"), "utf8");
    expect(shell, "pi-shell.mjs never reads the captured record").toContain('from "./record.mjs"');
    const captured: { tasks: readonly { id: string }[] } = JSON.parse(
      await readFile(join(ROOT, "scripts", "preview", "record", "session.json"), "utf8"),
    );
    const ids = captured.tasks.map((task) => task.id);
    for (const id of ["bg-v5y1b", "bg-4wu33"]) {
      expect(ids, `the capture does not hold ${id}, which the tour quotes`).toContain(id);
    }
  });

  it("declares every kept still with its fixture badge and visual baseline", () => {
    const outputs = STILLS.map((still) => still.out);
    expect(new Set(outputs).size, "two stills write the same file").toBe(outputs.length);
    expect(outputs).not.toContain("preview-failed.png");
    expect(outputs).not.toContain("preview-search.png");
    expect(outputs).not.toContain("preview-iteration.png");
    expect(outputs).not.toContain("preview-cmdloop.png");
    expect(outputs).not.toContain("preview-eventloop.png");
    for (const still of STILLS) {
      expect(still.fixture, `${still.out} must declare whether it is sample data`).toBe(true);
      expect(still.title.trim().length).toBeGreaterThan(0);
      expect(still.out).toMatch(/^preview(-[a-z]+)?\.png$/u);
    }
    expect(STILLS.filter((still) => still.visual === true).length).toBeGreaterThanOrEqual(2);
  });
});
