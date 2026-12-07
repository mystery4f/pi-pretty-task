#!/usr/bin/env node
/**
 * Print every preview as plain text, one frame at a time, with no browser.
 *
 * The fastest way to see what a preview change did to a frame: `npm run
 * preview:dump` needs only `npm run build`, and `--only chain` narrows it to the
 * frames whose label contains that word. Every image the README carries has a
 * frame here, so a page can be checked before a screenshot is spent on it.
 *
 * The frames themselves live in `frames.mjs`, which `check-frames.mjs` also uses:
 * the text a reader sees and the text the gate compares with the committed dump are
 * the same text.
 *
 * The animation's frames are `TOUR`'s, in `TOUR`'s order; a page the gif shows and this
 * dump does not is a bug, and `scripts/preview/gif-check.mjs` is what says so.
 *
 *   npm run preview:dump
 *   node scripts/preview/dump.mjs --only chain
 */

import { isMain } from "../main-guard.mjs";
import { formatFrames, previewFrames } from "./frames.mjs";

const only = process.argv.indexOf("--only");
const needle = only === -1 ? undefined : process.argv[only + 1];

async function main() {
  const frames = await previewFrames();
  const wanted =
    needle === undefined ? frames : frames.filter((frame) => frame.label.includes(needle));
  process.stdout.write(formatFrames(wanted));
}

if (isMain(import.meta.url)) await main();
