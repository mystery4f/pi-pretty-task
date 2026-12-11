/**
 * Frame-level text comparison for the preview pipeline.
 *
 * `formatFrames` in `frames.mjs` writes one header per frame carrying its row
 * count, then that many rows. The guard and the renderer both need to know
 * which frames differ, not just where the first difference sits: a single
 * wording change can move several frames at once, and a renderer should rewrite
 * exactly those images.
 *
 * This module is pure text: callers pass the committed dump and the current
 * dump, and receive labels. It never touches the filesystem or a browser.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

const HEADER = /^===== (.+) \((\d+) rows\) =====$/;

/**
 * Read `formatFrames` output back into frames, using the row count rather than
 * a blank line to know where a frame ends: blank rows are content too.
 */
export function parseFrameText(text) {
  const lines = text.split("\n");
  const frames = [];
  for (let at = 0; at < lines.length; ) {
    const header = HEADER.exec(lines[at]);
    if (header === null) {
      at += 1;
      continue;
    }
    const rows = Number(header[2]);
    frames.push({ label: header[1], lines: lines.slice(at + 1, at + 1 + rows) });
    at += rows + 1;
  }
  return frames;
}

/** True when two frames have the same rows, blank rows included. */
function sameLines(left, right) {
  return left.length === right.length && left.every((line, index) => line === right[index]);
}

/**
 * Compare two formatted dumps and name every frame that changed, appeared or
 * disappeared. The order follows the current dump for changed and added
 * frames, and the old dump for removed frames.
 */
export function diffFrameText(beforeText, afterText) {
  const before = new Map(parseFrameText(beforeText).map((frame) => [frame.label, frame.lines]));
  const after = new Map(parseFrameText(afterText).map((frame) => [frame.label, frame.lines]));
  const changed = [];
  const added = [];
  const removed = [];
  for (const [label, lines] of after) {
    const old = before.get(label);
    if (old === undefined) added.push(label);
    else if (!sameLines(old, lines)) changed.push(label);
  }
  for (const label of before.keys()) {
    if (!after.has(label)) removed.push(label);
  }
  return { changed, added, removed };
}

/** One line naming every differing frame, for a gate's error output. */
export function formatFrameDiff(diff) {
  const parts = [];
  if (diff.changed.length > 0)
    parts.push(`${String(diff.changed.length)} changed: ${diff.changed.join(", ")}`);
  if (diff.added.length > 0)
    parts.push(`${String(diff.added.length)} added: ${diff.added.join(", ")}`);
  if (diff.removed.length > 0)
    parts.push(`${String(diff.removed.length)} removed: ${diff.removed.join(", ")}`);
  return parts.length === 0
    ? "preview frames match."
    : `preview frames differ — ${parts.join("; ")}`;
}
