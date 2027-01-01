/**
 * Photographing the pages: one headless Chromium (an installed Edge or Chrome,
 * never a downloaded bundle), measured screenshots, and a GIF assembled from
 * per-frame screenshots composed onto one flat canvas.
 */

import { existsSync } from "node:fs";
import { pathToFileURL } from "node:url";
import gifenc from "gifenc";
import { PNG } from "pngjs";

const BROWSERS = [
  process.env.PREVIEW_BROWSER,
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/usr/bin/microsoft-edge-stable",
].filter((candidate) => candidate !== undefined);

/** Launch the first browser that starts, so the script needs no install step. */
export async function launchBrowser(chromium) {
  const problems = [];
  for (const candidate of BROWSERS) {
    if (!existsSync(candidate)) continue;
    try {
      return await chromium.launch({ executablePath: candidate });
    } catch (error) {
      problems.push(`${candidate}: ${error.message}`);
    }
  }
  for (const channel of ["msedge", "chrome"]) {
    try {
      return await chromium.launch({ channel });
    } catch (error) {
      problems.push(`${channel}: ${error.message}`);
    }
  }
  throw new Error(
    `no Chromium to drive; install Chrome or Edge, or set PREVIEW_BROWSER:\n  ${problems.join("\n  ")}`,
  );
}

/**
 * Screenshot one selector and return its measured PNG pixels. The selector is
 * `.stage` for stills and `.window` for GIF frames, so a frame's height follows
 * its real content instead of a precomputed chrome constant.
 */
export async function screenshot(browser, { htmlPath, outPath, scale = 1, selector = ".stage" }) {
  const context = await browser.newContext({
    viewport: { width: 1600, height: 1200 },
    deviceScaleFactor: scale,
  });
  try {
    const page = await context.newPage();
    await page.goto(pathToFileURL(htmlPath).href, { waitUntil: "load" });
    await page.evaluate(() => document.fonts.ready);
    const element = await page.$(selector);
    if (element === null) throw new Error(`no ${selector} in ${htmlPath}`);
    const buffer = await element.screenshot(outPath === undefined ? {} : { path: outPath });
    const png = PNG.sync.read(buffer);
    return { width: png.width, height: png.height, data: png.data, buffer: buffer.subarray() };
  } finally {
    await context.close();
  }
}

/** Compose one measured frame onto a shared canvas with a flat backdrop. */
export function composeFrame(frame, { width, height, padding, background = "#0b0d12" }) {
  const canvas = new PNG({ width, height });
  const hex = background.slice(1);
  const r = Number.parseInt(hex.slice(0, 2), 16);
  const g = Number.parseInt(hex.slice(2, 4), 16);
  const b = Number.parseInt(hex.slice(4, 6), 16);
  for (let index = 0; index < width * height; index += 1) {
    const offset = index * 4;
    canvas.data[offset] = r;
    canvas.data[offset + 1] = g;
    canvas.data[offset + 2] = b;
    canvas.data[offset + 3] = 255;
  }
  const x0 = Math.max(padding, Math.floor((width - frame.width) / 2));
  const y0 = padding;
  for (let y = 0; y < frame.height; y += 1) {
    const dy = y0 + y;
    if (dy < 0 || dy >= height) continue;
    for (let x = 0; x < frame.width; x += 1) {
      const dx = x0 + x;
      if (dx < 0 || dx >= width) continue;
      const src = (y * frame.width + x) * 4;
      const dst = (dy * width + dx) * 4;
      const alpha = frame.data[src + 3] / 255;
      canvas.data[dst] = Math.round(frame.data[src] * alpha + canvas.data[dst] * (1 - alpha));
      canvas.data[dst + 1] = Math.round(
        frame.data[src + 1] * alpha + canvas.data[dst + 1] * (1 - alpha),
      );
      canvas.data[dst + 2] = Math.round(
        frame.data[src + 2] * alpha + canvas.data[dst + 2] * (1 - alpha),
      );
      canvas.data[dst + 3] = 255;
    }
  }
  return PNG.sync.write(canvas);
}

/**
 * Assemble PNG screenshots into one looping GIF. All frames must already share
 * the same canvas dimensions; `delays[index]` overrides the pacing for one frame.
 */
export function writeGif({ frames, delay = 1_100, lastDelay = 2_600, delays }) {
  const { GIFEncoder, applyPalette, quantize } = gifenc;
  const gif = GIFEncoder();
  let expected = null;
  frames.forEach((frame, index) => {
    const png = PNG.sync.read(frame.data);
    if (expected === null) expected = { width: png.width, height: png.height };
    if (png.width !== expected.width || png.height !== expected.height) {
      throw new Error(
        `gif frame ${index} is ${png.width}x${png.height}, expected ${expected.width}x${expected.height}`,
      );
    }
    const palette = quantize(png.data, 256);
    gif.writeFrame(applyPalette(png.data, palette), png.width, png.height, {
      palette,
      delay: delays?.[index] ?? (index === frames.length - 1 ? lastDelay : delay),
      repeat: index === 0 ? 0 : undefined,
    });
  });
  gif.finish();
  return gif.bytes();
}
