#!/usr/bin/env node
/**
 * Fail when the panel's text and the committed preview images have drifted apart.
 *
 * The images in `docs/` are what a reader learns the panel from, and nothing used to
 * tie them to the code: `docs/preview*.png` sat rendered at an old commit while the
 * settings page had already been regrouped, and only a smoke test noticed. This
 * compares the panel's text against `docs/preview-frames.txt`, which is the dump of
 * the same text — a panel change without a regenerated dump fails here.
 *
 * It cannot see pixels, and it does not try: the widths live in `ch` units, so a font
 * fallback moves every image without changing a word.
 *
 *   npm run build && node scripts/preview/check-frames.mjs
 *   node scripts/preview/check-frames.mjs --write   # after an intended panel change
 */

import { readFileSync, writeFileSync } from "node:fs";
import { diffFrameText, formatFrameDiff } from "./frame-diff.mjs";
import { formatFrames, previewFrames } from "./frames.mjs";

const GOLDEN = "docs/preview-frames.txt";
const text = formatFrames(await previewFrames());

if (process.argv.includes("--write")) {
  writeFileSync(GOLDEN, text);
  console.log(`${GOLDEN} rewritten (${String(text.split("\n").length - 1)} lines).`);
  process.exit(0);
}

let golden;
try {
  golden = readFileSync(GOLDEN, "utf8");
} catch {
  console.error(`${GOLDEN} is missing. Run: node scripts/preview/check-frames.mjs --write`);
  process.exit(1);
}

if (golden === text) {
  console.log(`preview frames match ${GOLDEN}.`);
  process.exit(0);
}

const want = golden.split("\n");
const got = text.split("\n");
let at = 0;
while (at < want.length && at < got.length && want[at] === got[at]) at += 1;

const frame = (lines, index) => {
  let label = "?";
  for (let i = Math.min(index, lines.length - 1); i >= 0; i -= 1) {
    if (lines[i].startsWith("===== ")) {
      label = lines[i];
      break;
    }
  }
  return label;
};

console.error(formatFrameDiff(diffFrameText(golden, text)));
console.error(`preview frames changed at line ${String(at + 1)}`);
console.error(`  frame:    ${frame(want, at)}`);
console.error(`  ${GOLDEN}: ${JSON.stringify(want[at] ?? "")}`);
console.error(`  now:       ${JSON.stringify(got[at] ?? "")}`);
console.error("");
console.error("If the panel changed on purpose, regenerate the images and the dump:");
console.error("  node scripts/preview/check-frames.mjs --write && npm run preview");
process.exit(1);
