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
 * @typedef {{ changed: readonly string[], added: readonly string[], removed: readonly string[] }} FrameDiff
 * @typedef {{
 *   shots: readonly PreviewShot[],
 *   tourLabels: readonly string[],
 *   diff: FrameDiff | null,
 *   only: string | undefined,
 *   all: boolean,
 *   missing: ReadonlySet<string>,
 * }} PreviewPlanInput
 * @typedef {{ shots: readonly PreviewShot[], gif: boolean }} PreviewPlan
 */

/**
 * @param {PreviewPlanInput} input
 * @returns {PreviewPlan}
 */
export function planPreview({ shots, tourLabels, diff, only, all, missing }) {
  // `--only` is an explicit selection and wins over both the diff and `--all`:
  // it names one image (or the animation) and every other file stays untouched.
  if (only !== undefined) {
    return {
      shots: shots.filter((shot) => only === shot.label || only === shot.out),
      gif: only === "preview.gif",
    };
  }

  // No committed baseline, or `--all`: the old full render is the only safe plan.
  if (all || diff === null) return { shots: [...shots], gif: true };

  const changed = new Set([...diff.changed, ...diff.added]);
  const stills = shots.filter(
    (shot) => changed.has(shot.frame ?? shot.label) || missing.has(shot.out),
  );
  // The animation is one file: any changed TOUR frame, a removed TOUR frame
  // (the tour may have been shortened), or a missing gif rebuilds it as a whole.
  // A removed label that is not a current still frame was a TOUR frame.
  const stillFrames = new Set(shots.map((shot) => shot.frame ?? shot.label));
  const removedTour = diff.removed.some((label) => !stillFrames.has(label));
  const gif =
    missing.has("preview.gif") ||
    removedTour ||
    [...changed].some((label) => tourLabels.includes(label));

  return { shots: stills, gif };
}
