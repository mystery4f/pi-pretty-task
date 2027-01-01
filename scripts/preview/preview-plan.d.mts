/**
 * Types for `preview-plan.mjs`, which node runs directly and TypeScript cannot
 * read. The shapes are declared here so unit tests can import the real
 * functions and still be checked; keep them in step with the JSDoc there.
 */

import type { FrameDiff } from "./frame-diff.mjs";

export interface PreviewShot {
  readonly label: string;
  readonly out: string;
  readonly frame?: string;
}

export interface PreviewGif {
  readonly out: string;
  readonly labels: readonly string[];
}

export interface PreviewPlanInput {
  readonly shots: readonly PreviewShot[];
  readonly gifs: readonly PreviewGif[];
  readonly diff: FrameDiff | null;
  readonly only: string | undefined;
  readonly all: boolean;
  readonly missing: ReadonlySet<string>;
}

export interface PreviewPlan {
  readonly shots: readonly PreviewShot[];
  readonly gifs: readonly string[];
}

export declare function planPreview(input: PreviewPlanInput): PreviewPlan;
