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
import {
  captureTour,
  lastLines,
  renderChain,
  renderCommandLoop,
  renderEventLoop,
  renderFailed,
  renderIteration,
  renderList,
  renderSearch,
  renderSettings,
  renderTail,
} from "./render.mjs";
import { TOUR } from "./storyboard.mjs";
import { renderMessageCards, renderStatusLine } from "./transcript.mjs";

/** ANSI colours are invisible in a console dump and only make the columns drift. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: strips ANSI SGR colour sequences on purpose
const plain = (line) => line.replace(/\u001b\[[0-9;]*m/g, "").trimEnd();

async function stillFrames() {
  return [
    { label: "list", lines: lastLines(await renderList()) },
    { label: "tail", lines: lastLines(await renderTail()) },
    { label: "iteration", lines: lastLines(await renderIteration()) },
    { label: "chain", lines: lastLines(await renderChain()) },
    { label: "cmd-loop", lines: lastLines(await renderCommandLoop()) },
    { label: "event-loop", lines: lastLines(await renderEventLoop()) },
    { label: "failed", lines: lastLines(await renderFailed()) },
    { label: "search", lines: lastLines(await renderSearch()) },
    { label: "settings", lines: lastLines(await renderSettings()) },
    // The three transcript surfaces: entries and messages, reached without keystrokes.
    { label: "detach-card", lines: renderDetachCards() },
    { label: "cards", lines: renderMessageCards() },
    { label: "status", lines: await renderStatusLine() },
  ];
}

/**
 * The still images and the animation frames from one render pass. `preview.mjs`
 * plans what it will rewrite from this, and `previewFrames` reads the same
 * frames back, so the gate, the dump and the images cannot drift apart.
 */
export async function previewParts() {
  return {
    stills: await stillFrames(),
    // The animation's frames, in `TOUR`'s order: this file filters that list, it never
    // keeps one of its own, so a page the gif shows is always a page the dump prints.
    tour: await captureTour(TOUR),
  };
}

export async function previewFrames() {
  const { stills, tour } = await previewParts();
  return [...stills, ...tour];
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
