/**
 * The session-side wake diagnostics log (ADR-0067): one append-only file under
 * the agent directory that records what the event runtime logged, including a
 * bus subscribe that fell back to a local watch.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { wakeLogPath, writeWakeLog } from "../../src/tasks/loop/wake-log.js";
import { makeTempDir } from "../support/processes.js";

describe("writeWakeLog", () => {
  it("creates the pretty-task directory and appends timed lines", async () => {
    const temp = await makeTempDir();
    try {
      const path = wakeLogPath(temp.path);
      expect(path).toBe(join(temp.path, "pretty-task", "wake.log"));

      await writeWakeLog(temp.path, "first line", () => 0);
      await writeWakeLog(temp.path, "second line", () => 1_000);

      expect(await readFile(path, "utf8")).toBe(
        "1970-01-01T00:00:00.000Z [wake] first line\n1970-01-01T00:00:01.000Z [wake] second line\n",
      );
    } finally {
      await temp.dispose();
    }
  });

  it("swallows a write failure instead of changing what the caller does", async () => {
    const temp = await makeTempDir();
    try {
      await writeFile(join(temp.path, "pretty-task"), "not a directory");
      await expect(writeWakeLog(temp.path, "line")).resolves.toBeUndefined();
    } finally {
      await temp.dispose();
    }
  });
});
