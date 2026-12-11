/**
 * Types for `frame-diff.mjs`, which node runs directly and TypeScript cannot
 * read. The shapes are declared here so unit tests can import the real
 * functions and still be checked; keep them in step with the JSDoc there.
 */

export interface ParsedFrame {
  readonly label: string;
  readonly lines: readonly string[];
}

export interface FrameDiff {
  readonly changed: readonly string[];
  readonly added: readonly string[];
  readonly removed: readonly string[];
}

export declare function parseFrameText(text: string): readonly ParsedFrame[];
export declare function diffFrameText(beforeText: string, afterText: string): FrameDiff;
export declare function formatFrameDiff(diff: FrameDiff): string;
