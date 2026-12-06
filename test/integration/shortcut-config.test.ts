/**
 * A configured shortcut, end to end: the key in `pretty-task.json` is the key pi
 * registers, the receipt and the card name it, and two values that cannot work stop
 * the load instead of installing a shortcut nothing answers to (ADR-0037).
 *
 * These tests spawn real processes on purpose: what a detach proves is a race, and a
 * fake process would only prove the fake.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ADOPT_FOREGROUND_ENV } from "../../src/tasks/base/settings.js";
import { TASK_DETACHED_ENTRY_TYPE } from "../../src/ui/notification.js";
import { createHarness, type Harness, resultText } from "../support/extension-harness.js";
import { makeTempDir, waitFor, writeScript } from "../support/processes.js";

const SESSION = "session-shortcut-config";

interface TempDir {
  readonly path: string;
  dispose(): Promise<void>;
}

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const dispose of cleanups.splice(0)) await dispose();
});

/** A project whose `.pi/pretty-task.json` carries `settings`, and nothing else. */
async function projectWith(settings: Record<string, unknown>): Promise<TempDir> {
  const dir = await makeTempDir();
  cleanups.push(dir.dispose.bind(dir));
  await mkdir(join(dir.path, ".pi"), { recursive: true });
  await writeFile(
    join(dir.path, ".pi", "pretty-task.json"),
    `${JSON.stringify({ settings }, null, 2)}\n`,
    "utf8",
  );
  return dir;
}

/** A session in that project, with the foreground takeover on. */
async function setup(
  settings: Record<string, unknown>,
): Promise<{ harness: Harness; dir: TempDir }> {
  const dir = await projectWith(settings);
  const harness = createHarness(
    { cwd: dir.path, sessionId: SESSION },
    { env: { ...process.env, [ADOPT_FOREGROUND_ENV]: "on" } },
  );
  await harness.startSession();
  return { harness, dir };
}

describe("the configured shortcut", () => {
  it("registers the key the file names and nothing else", async () => {
    const { harness } = await setup({
      shortcuts: { tasks: "ctrl+shift+t", release: "alt+shift+b" },
    });
    // Normalized, not copied: `alt+shift+b` is stored and registered as `shift+alt+b`.
    expect(harness.shortcutKeys).toContain("shift+alt+b");
    expect(harness.shortcutKeys).toContain("ctrl+shift+t");
    expect(harness.shortcutKeys).not.toContain("ctrl+shift+b");
    expect(harness.shortcutKeys).not.toContain("shift+down");
  });

  it("moves the command in front to the background on that key, and says which one", async () => {
    const { harness, dir } = await setup({ shortcuts: { release: "alt+shift+b" } });
    const command = await writeScript(
      dir.path,
      "long.mjs",
      ["console.log('building the site');", "setInterval(() => {}, 1000);", ""].join("\n"),
    );
    const pending = harness.call("bash", { command });
    await waitFor(
      "the command to reach the foreground",
      () => harness.controller.foreground.live().length === 1,
    );
    await waitFor("the command's first line to reach the output file", async () => {
      const path = harness.controller.foreground.live()[0]?.outputPath;
      if (path === undefined) return false;
      return (await readFile(path, "utf8").catch(() => "")).includes("building the site");
    });

    await harness.runShortcut("shift+alt+b");
    const text = resultText(await pending);
    // The receipt a model reads names the key this load bound, not the package default.
    expect(text).toContain("the user moved it off the front with shift+alt+b");
    expect(text).not.toContain("ctrl+shift+b");

    const card = harness.entries.find((entry) => entry.customType === TASK_DETACHED_ENTRY_TYPE);
    expect(card, "the detach left no card").toBeDefined();
    // The card is drawn from the entry and the load's key: draw it and read the line.
    const drawn = harness.renderEntry(TASK_DETACHED_ENTRY_TYPE, card?.data);
    expect(drawn).toContain("shift+alt+b");

    const id = /↪ moved to (\S+)/.exec(text)?.[1];
    expect(id).toBeDefined();
    await harness.call("pretty_task_bg_kill", { id });
  });

  it("refuses to load when the two keys are one press", async () => {
    // pi's own check compares lower-case strings and would let this through; the plugin
    // compares the parsed forms and fails the load with a message that says why.
    await expect(
      setup({ shortcuts: { tasks: "alt+shift+b", release: "shift+alt+b" } }),
    ).rejects.toThrow(/are the same key "shift\+alt\+b"/u);
  });

  it("refuses to load on a value that is not a key", async () => {
    await expect(setup({ shortcuts: { release: "hyper+b" } })).rejects.toThrow(
      /settings\.shortcuts\.release does not accept the modifier "hyper"/u,
    );
  });
});
