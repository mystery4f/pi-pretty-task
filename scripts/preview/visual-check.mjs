#!/usr/bin/env node
/**
 * Local visual regression on key preview stills: compare the committed image
 * against a baseline copy with a global luminance SSIM score. CI keeps the text
 * and byte gates; this check is for local/on-demand detector of caption size,
 * spotlight contrast, or crop regressions that text snapshots cannot see.
 *
 *   node scripts/preview/visual-check.mjs          # compare
 *   node scripts/preview/visual-check.mjs --write  # accept current images as baseline
 */

import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PNG } from "pngjs";
import { STILLS } from "./manifest.mjs";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const DOCS = `${ROOT}docs/`;
const BASELINE = `${DOCS}preview-baseline/`;
const THRESHOLD = 0.99;
const write = process.argv.includes("--write");

function toGray(png) {
  const gray = new Float64Array(png.width * png.height);
  for (let index = 0; index < gray.length; index += 1) {
    const offset = index * 4;
    gray[index] =
      0.2126 * png.data[offset] + 0.7152 * png.data[offset + 1] + 0.0722 * png.data[offset + 2];
  }
  return gray;
}

/** Global SSIM over luminance, with a uniform window over the whole image. */
function ssim(a, b) {
  if (a.width !== b.width || a.height !== b.height) return 0;
  const av = toGray(a);
  const bv = toGray(b);
  const n = av.length;
  let sumA = 0;
  let sumB = 0;
  for (let index = 0; index < n; index += 1) {
    sumA += av[index];
    sumB += bv[index];
  }
  const meanA = sumA / n;
  const meanB = sumB / n;
  let varA = 0;
  let varB = 0;
  let cov = 0;
  for (let index = 0; index < n; index += 1) {
    const da = av[index] - meanA;
    const db = bv[index] - meanB;
    varA += da * da;
    varB += db * db;
    cov += da * db;
  }
  varA /= n;
  varB /= n;
  cov /= n;
  const c1 = (0.01 * 255) ** 2;
  const c2 = (0.03 * 255) ** 2;
  return (
    ((2 * meanA * meanB + c1) * (2 * cov + c2)) /
    ((meanA ** 2 + meanB ** 2 + c1) * (varA + varB + c2))
  );
}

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
  const score = ssim(PNG.sync.read(readFileSync(current)), PNG.sync.read(readFileSync(base)));
  const ok = score >= THRESHOLD;
  if (!ok) failed += 1;
  console.log(
    `${ok ? "ok" : "FAIL"}      ${still.out}  ssim ${score.toFixed(4)} (threshold ${String(THRESHOLD)})`,
  );
}
if (!write && failed > 0) {
  console.error(
    `\n${String(failed)} visual baseline check(s) failed; inspect the image or accept with --write.`,
  );
  process.exit(1);
}
