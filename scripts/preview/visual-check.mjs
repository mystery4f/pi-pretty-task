#!/usr/bin/env node
/**
 * Local visual regression on key preview stills: compare the committed image
 * against a baseline copy with a global luminance SSIM score. CI runs this
 * check alongside the text and byte gates; it catches caption size, spotlight
 * contrast, or crop regressions that text snapshots cannot see.
 *
 *   node scripts/preview/visual-check.mjs          # compare
 *   node scripts/preview/visual-check.mjs --write  # accept current images as baseline
 */

import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { comparePngFiles, DEFAULT_SSIM_THRESHOLD } from "@mystery4f/pi-preview";
import { STILLS } from "./manifest.mjs";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const DOCS = `${ROOT}docs/`;
const BASELINE = `${DOCS}preview-baseline/`;
const THRESHOLD = DEFAULT_SSIM_THRESHOLD;
const write = process.argv.includes("--write");

const stills = STILLS.filter((still) => still.visual === true);
mkdirSync(BASELINE, { recursive: true });
let failed = 0;
for (const still of stills) {
  const current = `${DOCS}${still.out}`;
  const base = `${BASELINE}${still.out}`;
  if (write) {
    copyFileSync(current, base);
    console.log(`baseline  ${still.out}`);
    continue;
  }
  if (!existsSync(base)) {
    console.error(`missing baseline ${base}; run with --write once`);
    failed += 1;
    continue;
  }
  if (!existsSync(current)) {
    console.error(`missing current image ${current}`);
    failed += 1;
    continue;
  }
  const comparison = comparePngFiles(current, base, THRESHOLD);
  if (!comparison.ok) failed += 1;
  console.log(
    `${comparison.ok ? "ok" : "FAIL"}      ${still.out}  ssim ${comparison.ssim.toFixed(4)} (threshold ${String(THRESHOLD)}), bytes ${comparison.bytesIdentical ? "identical" : "differ"}`,
  );
}
if (!write && failed > 0) {
  console.error(
    `\n${String(failed)} visual baseline check(s) failed; inspect the image or accept with --write.`,
  );
  process.exit(1);
}
