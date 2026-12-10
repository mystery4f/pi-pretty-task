/**
 * The code fingerprint a handover is keyed by (ADR-0046): what "the same code"
 * means for two loads of one process. It covers every file under the extension's
 * source directory and nothing about where that directory sits.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { sourceFingerprint } from "../../src/entry/source-fingerprint.js";
import { makeTempDir } from "../support/processes.js";

const cleanup: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanup.length > 0) await cleanup.pop()?.();
});

/** A source tree built from relative paths, written in the order given. */
async function sourceTree(files: Record<string, string>): Promise<string> {
  const dir = await makeTempDir();
  cleanup.push(dir.dispose);
  write(dir.path, files);
  return dir.path;
}

function write(root: string, files: Record<string, string>): void {
  for (const [path, content] of Object.entries(files)) {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
}

describe("the source fingerprint", () => {
  it("is the same for the same files wherever the tree sits and whichever was written first", async () => {
    const first = await sourceTree({
      "a.ts": "export const a = 1;",
      "n/b.ts": "export const b = 2;",
    });
    const second = await sourceTree({
      "n/b.ts": "export const b = 2;",
      "a.ts": "export const a = 1;",
    });

    expect(sourceFingerprint(first)).toBe(sourceFingerprint(first));
    expect(sourceFingerprint(second)).toBe(sourceFingerprint(first));
  });

  it("changes when a file's content changes", async () => {
    const dir = await sourceTree({ "a.ts": "export const a = 1;" });
    const before = sourceFingerprint(dir);

    writeFileSync(join(dir, "a.ts"), "export const a = 2;");

    expect(sourceFingerprint(dir)).not.toBe(before);
  });

  it("changes when a file is added", async () => {
    const dir = await sourceTree({ "a.ts": "export const a = 1;" });
    const before = sourceFingerprint(dir);

    write(dir, { "n/c.ts": "export const c = 3;" });

    expect(sourceFingerprint(dir)).not.toBe(before);
  });

  it("changes when a file is removed", async () => {
    const dir = await sourceTree({
      "a.ts": "export const a = 1;",
      "n/b.ts": "export const b = 2;",
    });
    const before = sourceFingerprint(dir);

    rmSync(join(dir, "n", "b.ts"));

    expect(sourceFingerprint(dir)).not.toBe(before);
  });

  it("tells two files apart by path, not only by content", async () => {
    const here = await sourceTree({ "a.ts": "export const a = 1;", "b.ts": "export const b = 2;" });
    const there = await sourceTree({
      "a.ts": "export const b = 2;",
      "b.ts": "export const a = 1;",
    });

    expect(sourceFingerprint(there)).not.toBe(sourceFingerprint(here));
  });
});
