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
 */

import { readFileSync } from "node:fs";
import { basename } from "node:path";

import { GIFS, LIMITS } from "./manifest.mjs";

const ROOT = new URL("../../", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const LAYOUT = `${ROOT}docs/preview-layout.json`;

/** Frame count, canvas and the delay of each frame, straight out of the bytes. */
function readGif(path) {
  const buf = readFileSync(path);
  const width = buf.readUInt16LE(6);
  const height = buf.readUInt16LE(8);
  const packed = buf[10];
  let at = 13;
  if (packed & 0x80) at += 3 * 2 ** ((packed & 7) + 1);
  const frames = [];
  let pendingDelay = 0;
  while (at < buf.length) {
    const marker = buf[at];
    if (marker === 0x21) {
      const label = buf[at + 1];
      const size = buf[at + 2];
      const start = at + 3;
      if (label === 0xf9) pendingDelay = buf.readUInt16LE(start + 1) * 10;
      let cursor = start + size;
      while (buf[cursor] !== 0) cursor += buf[cursor] + 1;
      at = cursor + 1;
      continue;
    }
    if (marker === 0x2c) {
      const image = buf[at + 9];
      let cursor = at + 10;
      if (image & 0x80) cursor += 3 * 2 ** ((image & 7) + 1);
      let bytes = 0;
      let walk = cursor + 1;
      while (buf[walk] !== 0) {
        bytes += buf[walk];
        walk += buf[walk] + 1;
      }
      frames.push({ delay: pendingDelay, bytes });
      at = walk + 1;
      pendingDelay = 0;
      continue;
    }
    if (marker === 0x3b) break;
    at += 1;
  }
  return { width, height, bytes: buf.length, frames };
}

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

  if (gif.frames.length !== framesSpec.length) {
    note(
      `the gif plays ${String(gif.frames.length)} frames, manifest names ${String(framesSpec.length)}`,
    );
  }
  if (!layoutGif) {
    note("docs/preview-layout.json has no measured layout for this animation");
  } else {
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
  for (const [index, step] of framesSpec.entries()) {
    const frame = gif.frames[index];
    if (frame === undefined) break;
    if (frame.delay !== step.ms) {
      note(
        `frame ${String(index)} (${step.label}) holds ${String(frame.delay)} ms, manifest says ${String(step.ms)}`,
      );
    }
  }
  const loopMs = gif.frames.reduce((sum, frame) => sum + frame.delay, 0);
  if (loopMs > LIMITS.maxLoopMs) {
    note(`one loop is ${String(loopMs)} ms, over the ${String(LIMITS.maxLoopMs)} ms limit`);
  }
  if (loopMs > spec.targetLoopMs) {
    note(`one loop is ${String(loopMs)} ms, over the ${String(spec.targetLoopMs)} ms target`);
  }
  if (loopMs < spec.minLoopMs) {
    note(`one loop is ${String(loopMs)} ms, under the ${String(spec.minLoopMs)} ms target`);
  }
  if (gif.bytes > LIMITS.maxBytes) {
    note(`the gif is ${String(gif.bytes)} bytes, over the ${String(LIMITS.maxBytes)} byte limit`);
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
  const loopMs = gif.frames.reduce((sum, frame) => sum + frame.delay, 0);
  const kb = (gif.bytes / 1024).toFixed(1);
  console.log(
    `${basename(path)} matches manifest and layout: ${String(spec.frames.length)} frames, ${String(gif.width)}x${String(gif.height)}, ${kb} KB, one loop ${(loopMs / 1000).toFixed(1)} s`,
  );
  for (const [index, step] of spec.frames.entries()) {
    const frame = gif.frames[index];
    console.log(
      `  ${String(index + 1).padStart(2, "0")} ${step.label.padEnd(26)} ${String(step.ms).padStart(5)} ms  ${(frame.bytes / 1024).toFixed(1)} KB`,
    );
  }
}
