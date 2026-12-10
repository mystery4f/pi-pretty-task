/**
 * One temp file per atomic write: two writers of one target never share a name, and
 * a write that cannot land removes the temp it made (ADR-0046, ADR-0024, ticket #77).
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { mkdir, readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { setTempPathForTest, writeAtomic } from "../../src/tasks/base/atomic.js";
import { makeTempDir } from "../support/processes.js";

const directories: Array<{ path: string; dispose(): Promise<void> }> = [];

afterEach(async () => {
  setTempPathForTest(undefined);
  await Promise.all(directories.splice(0).map((directory) => directory.dispose()));
});

async function tempTarget(): Promise<string> {
  const directory = await makeTempDir();
  directories.push(directory);
  return join(directory.path, "record.json");
}

describe("writeAtomic", () => {
  it("leaves one whole generation when two writes of one target overlap", async () => {
    const path = await tempTarget();
    const first = `{"generation":"first","padding":"${"a".repeat(400)}"}`;
    const second = `{"generation":"second","padding":"${"b".repeat(400)}"}`;

    await Promise.all([writeAtomic(path, first), writeAtomic(path, second)]);

    // Neither bytes nor a missing file: the reader gets one whole generation.
    expect([first, second]).toContain(await readFile(path, "utf8"));
    expect(await readdir(dirname(path))).toEqual(["record.json"]);
  });

  it("removes its own temp file when the write cannot land", async () => {
    const path = await tempTarget();
    // A non-empty directory where the target belongs: the rename cannot land.
    await mkdir(join(path, "inner"), { recursive: true });

    await expect(writeAtomic(path, "next generation")).rejects.toThrow();

    const left = (await readdir(dirname(path))).filter((name) => name.endsWith(".tmp"));
    expect(left).toEqual([]);
  });

  it("names a temp file per write, so a forced failure cannot block the next write", async () => {
    const path = await tempTarget();
    const seen: string[] = [];
    setTempPathForTest((target) => {
      const temp = `${target}.${seen.length}.tmp`;
      seen.push(temp);
      return temp;
    });

    await writeAtomic(path, "one");
    await writeAtomic(path, "two");

    expect(new Set(seen).size).toBe(2);
    expect(await readFile(path, "utf8")).toBe("two");
  });
});
