#!/usr/bin/env node
/**
 * Hold every `docs/preview*.gif` to the manifest and the measured layout, without a browser.
 *
 * Capture and layout checks run in CI alongside the text gate; the stages are
 * declared in `scripts/preview/manifest.mjs`. This script answers what only the
 * bytes and measured DOM can: does the shipped gif play the manifest's frames,
 * with its timing, inside the measured canvas and the declared limits?
 *
 *   node scripts/preview/gif-check.mjs        # exit 0, or exit 1 with what is off
 *   node scripts/preview/gif-check.mjs docs/preview.gif  # check one candidate
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { buildGifManifest, readGif, validateGif } from "@mystery4f/pi-preview";
import { GIFS, LIMITS } from "./manifest.mjs";

const ROOT = new URL("../../", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const LAYOUT = `${ROOT}docs/preview-layout.json`;

const candidate = process.argv[2];
const targets = candidate
  ? [
      {
        spec: GIFS.find((gif) => basename(candidate) === gif.out) ?? GIFS[0],
        path: candidate,
      },
    ]
  : GIFS.map((spec) => ({ spec, path: `${ROOT}docs/${spec.out}` }));

const layout = JSON.parse(readFileSync(LAYOUT, "utf8"));
const gifLayouts = layout.gifs ?? {};
const problems = [];

for (const { spec, path } of targets) {
  const note = (message) => problems.push(`${spec.out}: ${message}`);
  const gif = readGif(path);
  const framesSpec = spec.frames;
  const layoutGif = gifLayouts[spec.out];

  for (const problem of validateGif(gif, {
    limits: LIMITS,
    spec: {
      frames: framesSpec.map(({ label, ms }) => ({ label, ms })),
      targetLoopMs: spec.targetLoopMs,
      minLoopMs: spec.minLoopMs,
    },
  })) {
    note(problem);
  }

  if (!layoutGif) {
    note("docs/preview-layout.json has no measured layout for this animation");
    continue;
  }
  const frameLayouts = layoutGif.frames;
  if (frameLayouts.length !== framesSpec.length) {
    note(
      `layout records ${String(frameLayouts.length)} frames, manifest names ${String(framesSpec.length)}`,
    );
  }
  for (const [index, step] of framesSpec.entries()) {
    if (frameLayouts[index]?.label !== step.label) {
      note(
        `layout frame ${String(index)} is ${String(frameLayouts[index]?.label)}, manifest says ${step.label}`,
      );
    }
  }
  if (frameLayouts.length > 0) {
    const maxWidth = Math.max(...frameLayouts.map((frame) => frame.width));
    const maxHeight = Math.max(...frameLayouts.map((frame) => frame.height));
    const expectedWidth = maxWidth + layoutGif.padding * 2;
    const expectedHeight = maxHeight + layoutGif.padding * 2;
    if (layoutGif.width !== expectedWidth || layoutGif.height !== expectedHeight) {
      note(
        `layout canvas is ${String(layoutGif.width)}x${String(layoutGif.height)}; measured frames + ${String(layoutGif.padding)} padding need ${String(expectedWidth)}x${String(expectedHeight)}`,
      );
    }
    if (gif.width !== layoutGif.width || gif.height !== layoutGif.height) {
      note(
        `the gif is ${String(gif.width)}x${String(gif.height)}; layout says ${String(layoutGif.width)}x${String(layoutGif.height)}`,
      );
    }
  }
  for (const [index, step] of framesSpec.entries()) {
    if (layoutGif.delays[index] !== step.ms) {
      note(
        `layout delay ${String(index)} is ${String(layoutGif.delays[index])}, manifest says ${String(step.ms)}`,
      );
    }
  }
}

if (problems.length > 0) {
  console.error(
    `preview animations do not match the manifest / layout (${String(problems.length)} problem(s)):`,
  );
  for (const problem of problems) console.error(`  - ${problem}`);
  console.error("\nRe-run `npm run preview -- --all` after changing the manifest or a page.");
  process.exit(1);
}

for (const { spec, path } of targets) {
  const gif = readGif(path);
  const manifest = buildGifManifest(gif, {
    frames: spec.frames.map(({ label, ms }) => ({ label, ms })),
  });
  const kb = (gif.bytes / 1024).toFixed(1);
  console.log(
    `${basename(path)} matches manifest and layout: ${String(spec.frames.length)} frames, ${String(gif.width)}x${String(gif.height)}, ${kb} KB, one loop ${(manifest.loopMs / 1000).toFixed(1)} s`,
  );
  for (const [index, step] of spec.frames.entries()) {
    const frame = gif.frames[index];
    console.log(
      `  ${String(index + 1).padStart(2, "0")} ${step.label.padEnd(26)} ${String(step.ms).padStart(5)} ms  ${((frame?.bytes ?? 0) / 1024).toFixed(1)} KB`,
    );
  }
}
