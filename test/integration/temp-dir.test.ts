/**
 * Tidying up a test's temporary directory must never be what fails the test. On
 * Windows a child process keeps its working directory open, and the OS refuses to
 * remove that directory however long the retries run — which once turned two
 * passing integration cases red on a CI runner with an `EBUSY` and no assertion
 * behind it.
 *
 * This lives in `test/integration/` because both cases spawn a real child: the
 * hold is a real directory handle, and no fake can produce one (issue #59).
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { makeTempDir } from "../support/processes.js";

describe("a test's temporary directory", () => {
  it("gives way instead of failing when a child still holds it", async () => {
    const work = await makeTempDir();
    const holder = spawn(process.execPath, ["-e", "setTimeout(() => undefined, 30000)"], {
      cwd: work.path,
      stdio: "ignore",
    });

    try {
      await expect(work.dispose()).resolves.toBeUndefined();
    } finally {
      holder.kill();
    }
  });

  it("removes the directory once the child lets go, without sleeping out the retry budget", async () => {
    const work = await makeTempDir();
    // The child holds the directory for a moment and then exits on its own, so
    // the release is raced against the retries instead of the retries running
    // their full fixed wait against a holder that never leaves (issue #59).
    const holder = spawn(process.execPath, ["-e", "setTimeout(() => process.exit(0), 150)"], {
      cwd: work.path,
      stdio: "ignore",
    });

    try {
      await expect(work.dispose()).resolves.toBeUndefined();
      expect(existsSync(work.path)).toBe(false);
    } finally {
      holder.kill();
    }
  });
});
