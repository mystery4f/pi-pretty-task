#!/usr/bin/env node
/**
 * Regenerate the README images from the real panel.
 *
 *   npm run preview          # rewrite only the images whose frame text changed
 *   npm run preview -- --all             # rewrite every image
 *   npm run preview -- --only <label|gif> # rewrite one image, partial report
 *   npm run preview -- --baseline <path> # compare against another frame dump
 *   PREVIEW_BROWSER=/path/to/chrome npm run preview
 *   PREVIEW_FRAMES=1 npm run preview     # keep one PNG per animation frame
 *
 * The panel comes from `dist/`, so a change in `src/ui/panel/` lands in the
 * images the next time this runs. Scratch HTML and frames go to `.tmp/preview/`.
 */

import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import "./pin-environment.mjs";
import { isMain } from "../main-guard.mjs";
import { diffFrameText, formatFrameDiff } from "./frame-diff.mjs";
import { formatFrames, previewParts } from "./frames.mjs";
import { GIFS, STILLS, TITLE, TOUR_TITLE } from "./manifest.mjs";
import { terminalPage } from "./page.mjs";
import { planPreview } from "./preview-plan.mjs";
import { composeFrame, launchBrowser, screenshot, writeGif } from "./shoot.mjs";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const DOCS = `${ROOT}docs/`;
const SCRATCH = `${ROOT}.tmp/preview/`;
const GOLDEN = "docs/preview-frames.txt";
const GIF_PADDING = 32;

/**
 * The frame text this run is measured against: the explicit working-tree copy
 * (or `--baseline <path>`). There is no git baseline: what is on disk is what
 * the run compares with, and `--only` reports that it is a partial render.
 */
function readBaseline(path) {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

const tourTitle = (frame) =>
  (frame.title ?? TOUR_TITLE).replace("~/work/storefront", "~/pi-pretty-task");
const kb = (path) => Math.round(statSync(path).size / 102.4) / 10;

function writePage(name, page) {
  const path = `${SCRATCH}${name}.html`;
  const { title, ...rest } = page;
  writeFileSync(path, terminalPage({ title: title ?? TITLE, ...rest }));
  return path;
}

function readLayout() {
  try {
    return JSON.parse(readFileSync(`${DOCS}preview-layout.json`, "utf8"));
  } catch {
    return { stills: {}, gifs: {} };
  }
}

async function main() {
  mkdirSync(SCRATCH, { recursive: true });
  mkdirSync(DOCS, { recursive: true });

  const onlyIndex = process.argv.indexOf("--only");
  const only = onlyIndex === -1 ? undefined : process.argv[onlyIndex + 1];
  const baselineIndex = process.argv.indexOf("--baseline");
  const baselinePath =
    baselineIndex === -1 ? `${ROOT}${GOLDEN}` : resolveBaseline(process.argv[baselineIndex + 1]);
  const all = process.argv.includes("--all");

  const { stills, gifs } = await previewParts();
  const stillLines = new Map(stills.map((frame) => [frame.label, frame.lines]));
  const linesOf = (label) => {
    const lines = stillLines.get(label);
    if (lines === undefined) throw new Error(`preview renders no frame named ${label}`);
    return lines;
  };

  const shots = STILLS.map((still) => ({
    label: still.frame,
    lines: linesOf(still.frame),
    out: still.out,
    title: still.title,
    fixture: still.fixture,
  }));

  const baseline = all || only !== undefined ? null : readBaseline(baselinePath);
  const allFrames = [...stills, ...gifs.flatMap((gif) => gif.frames)];
  const currentText = formatFrames(allFrames);
  const diff = baseline === null ? null : diffFrameText(baseline, currentText);
  const missing = new Set(
    [...shots.map((shot) => shot.out), ...GIFS.map((gif) => gif.out)].filter(
      (out) => !existsSync(`${DOCS}${out}`),
    ),
  );
  const plan = planPreview({
    shots,
    gifs: gifs.map((gif) => ({ out: gif.out, labels: gif.frames.map((frame) => frame.label) })),
    diff,
    only,
    all,
    missing,
  });

  if (only !== undefined && plan.shots.length === 0 && plan.gifs.length === 0) {
    throw new Error(
      `no image named ${only}: one of ${shots.map((shot) => shot.label).join(", ")}, ${GIFS.map((gif) => gif.out).join(", ")}`,
    );
  }

  if (only !== undefined) {
    console.log(
      `partial render: --only ${only}; docs/preview-frames.txt and other images were not rewritten.`,
    );
  } else {
    console.log(`baseline: ${baselinePath}`);
  }
  if (diff !== null) console.log(formatFrameDiff(diff));
  if (plan.shots.length === 0 && plan.gifs.length === 0) {
    console.log("no preview image rewritten.");
    return;
  }
  const layout = readLayout();
  if (!layout.stills || typeof layout.stills !== "object") layout.stills = {};
  if (!layout.gifs || typeof layout.gifs !== "object") layout.gifs = {};
  const stillOuts = new Set(STILLS.map((still) => still.out));
  const gifOuts = new Set(GIFS.map((gif) => gif.out));
  layout.stills = Object.fromEntries(
    Object.entries(layout.stills).filter(([out]) => stillOuts.has(out)),
  );
  layout.gifs = Object.fromEntries(Object.entries(layout.gifs).filter(([out]) => gifOuts.has(out)));
  const wrote = [];
  const browser = await launchBrowser(chromium);
  try {
    for (const shot of plan.shots) {
      const measured = await screenshot(browser, {
        htmlPath: writePage(shot.label, {
          lines: shot.lines,
          title: shot.title,
          fixture: shot.fixture,
        }),
        outPath: `${DOCS}${shot.out}`,
        scale: 2,
        selector: ".stage",
      });
      layout.stills[shot.out] = { width: measured.width, height: measured.height };
      wrote.push(shot.out);
    }

    for (const gifOut of plan.gifs) {
      const spec = GIFS.find((gif) => gif.out === gifOut);
      const renderedGif = gifs.find((gif) => gif.out === gifOut);
      if (spec === undefined || renderedGif === undefined) {
        throw new Error(`manifest and frames disagree about animation ${gifOut}`);
      }
      if (renderedGif.frames.length !== spec.frames.length) {
        throw new Error(
          `${gifOut} rendered ${String(renderedGif.frames.length)} frames, manifest names ${String(spec.frames.length)}`,
        );
      }
      const rendered = [];
      for (const [index, frame] of renderedGif.frames.entries()) {
        const step = spec.frames[index];
        if (step === undefined || frame.label !== step.label) {
          throw new Error(
            `frame ${frame.label} is out of order, manifest says ${String(step?.label)}`,
          );
        }
        if (frame.badge !== step.key) {
          throw new Error(
            `frame ${frame.label} answers to ${JSON.stringify(frame.badge)}, manifest says ${JSON.stringify(step.key)}`,
          );
        }
        const name = `${gifOut.replace(/\.[a-z]+$/u, "")}-${String(index).padStart(2, "0")}`;
        const htmlPath = writePage(name, {
          lines: frame.lines,
          title: tourTitle(frame),
          step: String(index + 1).padStart(2, "0"),
          action: step.action,
          result: step.result,
          focus: step.focus,
          spotlight: step.spotlight,
          fixture: spec.fixture,
          ...(step.hint === undefined ? {} : { hint: step.hint }),
          ...(frame.editor === undefined ? {} : { editor: frame.editor }),
          badge: frame.badge,
        });
        const shot = await screenshot(browser, {
          htmlPath,
          scale: 1,
          selector: ".window",
        });
        if (process.env.PREVIEW_FRAMES === "1") {
          writeFileSync(`${SCRATCH}${name}.png`, shot.buffer);
        }
        rendered.push({
          label: frame.label,
          width: shot.width,
          height: shot.height,
          data: shot.data,
        });
      }
      const canvasWidth = Math.max(...rendered.map((frame) => frame.width)) + GIF_PADDING * 2;
      const canvasHeight = Math.max(...rendered.map((frame) => frame.height)) + GIF_PADDING * 2;
      const frames = rendered.map((frame) => ({
        label: frame.label,
        data: composeFrame(frame, {
          width: canvasWidth,
          height: canvasHeight,
          padding: GIF_PADDING,
        }),
      }));
      const delays = renderedGif.frames.map((frame) => frame.ms);
      const gif = `${SCRATCH}${spec.out}`;
      writeFileSync(gif, writeGif({ frames, delays }));
      try {
        writeFileSync(`${DOCS}${spec.out}`, readFileSync(gif));
        rmSync(gif);
        wrote.push(spec.out);
      } catch (error) {
        if (error?.code !== "EBUSY" && error?.code !== "EPERM") throw error;
        console.log(
          `docs/${spec.out} is open in another program — close it and re-run, or copy ${gif} into docs/`,
        );
      }
      layout.gifs[spec.out] = {
        width: canvasWidth,
        height: canvasHeight,
        padding: GIF_PADDING,
        frames: rendered.map((frame) => ({
          label: frame.label,
          width: frame.width,
          height: frame.height,
        })),
        delays,
      };
      for (const frame of renderedGif.frames) console.log(`  frame ${frame.label}`);
    }

    writeFileSync(`${DOCS}preview-layout.json`, `${JSON.stringify(layout, null, 2)}\n`);
    for (const name of wrote) console.log(`${name}  ${String(kb(`${DOCS}${name}`))} KB`);
  } finally {
    await browser.close();
  }
}

function resolveBaseline(raw) {
  if (raw === undefined) throw new Error("--baseline needs a path");
  return raw.startsWith("/") ? raw : `${ROOT}${raw}`;
}

// Rendering is what this file does when it is run, not when it is imported: one stray
// `import()` of this module rewrote twelve committed images.
if (isMain(import.meta.url)) await main();
