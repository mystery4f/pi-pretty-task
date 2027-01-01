/**
 * Every preview as plain text, one frame at a time, with no browser.
 *
 * Shared by `dump.mjs` (which prints them) and `check-frames.mjs` (which compares
 * them with the committed `docs/preview-frames.txt`), so the text a reader sees and
 * the text a gate checks cannot drift apart. Both need `npm run build` first: the
 * panel they render is imported from `dist/`.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import "./pin-environment.mjs";
import { renderDetachCards } from "./card.mjs";
import { GIFS, STILLS } from "./manifest.mjs";
import {
  captureTour,
  lastLines,
  renderChain,
  renderList,
  renderSettings,
  renderTail,
} from "./render.mjs";
import { renderMessageCards, renderStatusLine } from "./transcript.mjs";

/** ANSI colours are invisible in a console dump and only make the columns drift. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: strips ANSI SGR colour sequences on purpose
const plain = (line) => line.replace(/\u001b\[[0-9;]*m/g, "").trimEnd();

/** One renderer per manifest still frame; a missing entry fails loudly. */
const STILL_RENDERERS = {
  list: async () => lastLines(await renderList()),
  tail: async () => lastLines(await renderTail()),
  chain: async () => lastLines(await renderChain()),
  settings: async () => lastLines(await renderSettings()),
  "detach-card": () => renderDetachCards(),
  cards: () => renderMessageCards(),
  status: async () => renderStatusLine(),
};

async function stillFrames() {
  const frames = [];
  for (const still of STILLS) {
    const renderer = STILL_RENDERERS[still.frame];
    if (renderer === undefined)
      throw new Error(`no still renderer for manifest frame ${still.frame}`);
    frames.push({ label: still.frame, lines: await renderer() });
  }
  return frames;
}

/**
 * The still images and every animation's frames from one render pass. `preview.mjs`
 * plans what it will rewrite from this, and `previewFrames` reads the same
 * frames back, so the gate, the dump and the images cannot drift apart.
 */
export async function previewParts() {
  const gifs = [];
  for (const gif of GIFS) {
    gifs.push({ out: gif.out, frames: await captureTour(gif.frames) });
  }
  return { stills: await stillFrames(), gifs };
}

export async function previewFrames() {
  const { stills, gifs } = await previewParts();
  return [...stills, ...gifs.flatMap((gif) => gif.frames)];
}

/** The dump's own text: a header per frame with its row count, then the rows. */
export function formatFrames(frames) {
  const out = [];
  for (const frame of frames) {
    out.push(`\n===== ${frame.label} (${String(frame.lines.length)} rows) =====`);
    for (const line of frame.lines) out.push(plain(line));
  }
  return `${out.join("\n")}\n`;
}
