/**
 * Which images `preview.mjs` writes, decided from the frame-text diff.
 *
 * The plan is pure: the caller reads the committed baseline, the current frame
 * text and which output files exist, then passes them here so the selection can
 * be tested without a browser. `preview.mjs` only executes the plan.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

/**
 * @typedef {{ label: string, out: string, frame?: string }} PreviewShot
 * @typedef {{ out: string, labels: readonly string[] }} PreviewGif
 * @typedef {{ changed: readonly string[], added: readonly string[], removed: readonly string[] }} FrameDiff
 * @typedef {{
 *   shots: readonly PreviewShot[],
 *   gifs: readonly PreviewGif[],
 *   diff: FrameDiff | null,
 *   only: string | undefined,
 *   all: boolean,
 *   missing: ReadonlySet<string>,
 * }} PreviewPlanInput
 * @typedef {{ shots: readonly PreviewShot[], gifs: readonly string[] }} PreviewPlan
 */

/**
 * @param {PreviewPlanInput} input
 * @returns {PreviewPlan}
 */
export function planPreview({ shots, gifs, diff, only, all, missing }) {
  // `--only` is an explicit selection and wins over both the diff and `--all`:
  // it names one image (or one animation) and every other file stays untouched.
  if (only !== undefined) {
    return {
      shots: shots.filter((shot) => only === shot.label || only === shot.out),
      gifs: gifs.filter((gif) => only === gif.out).map((gif) => gif.out),
    };
  }

  // No committed baseline, or `--all`: the old full render is the only safe plan.
  if (all || diff === null) {
    return { shots: [...shots], gifs: gifs.map((gif) => gif.out) };
  }

  const changed = new Set([...diff.changed, ...diff.added]);
  const stillFrames = new Set(shots.map((shot) => shot.frame ?? shot.label));
  const stills = shots.filter(
    (shot) => changed.has(shot.frame ?? shot.label) || missing.has(shot.out),
  );
  // A removed label that no current still claims was a frame of some animation, so
  // every animation is rebuilt rather than guessing which one lost it.
  const removedOrphan = diff.removed.some((label) => !stillFrames.has(label));
  const rebuilt = gifs
    .filter(
      (gif) =>
        missing.has(gif.out) || removedOrphan || gif.labels.some((label) => changed.has(label)),
    )
    .map((gif) => gif.out);

  return { shots: stills, gifs: rebuilt };
}
