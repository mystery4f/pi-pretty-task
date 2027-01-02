/**
 * The two shortcut keys as configuration (ADR-0037): the defaults per platform, the
 * spellings accepted, what a bad value says, and the conflict pi's own check cannot
 * see.
 *
 * Nothing here spawns: the parse and the four-layer merge are plain values, and the
 * end-to-end "the configured key really is the registered key" lives in
 * `test/integration/shortcut-config.test.ts` where a real process can be detached.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  isReloadRequiredSetting,
  parseSettingsObject,
  readSettings,
} from "../../src/config/settings.js";
import {
  defaultShortcutKeyIds,
  defaultShortcuts,
  parseShortcutKey,
  shortcutLabel,
} from "../../src/tasks/base/shortcut.js";
import { makeTempDir } from "../support/processes.js";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const dispose of cleanups.splice(0)) await dispose();
});

/** A project directory whose `.pi/pretty-task.json` holds `settings`. */
async function projectWith(settings: Record<string, unknown>): Promise<string> {
  const dir = await makeTempDir();
  cleanups.push(dir.dispose.bind(dir));
  await mkdir(join(dir.path, ".pi"), { recursive: true });
  await writeFile(
    join(dir.path, ".pi", "pretty-task.json"),
    `${JSON.stringify({ settings }, null, 2)}\n`,
    "utf8",
  );
  return dir.path;
}

describe("the shortcut defaults", () => {
  it("answers the key both features shipped with, on every platform the plugin runs on", () => {
    for (const platform of ["linux", "win32", "darwin"] as const) {
      expect(defaultShortcutKeyIds(platform)).toEqual({
        tasks: "shift+down",
        release: "ctrl+shift+b",
      });
    }
  });

  it("resolves them without a file, so a fresh install binds something", () => {
    const settings = readSettings({
      env: {},
      projectDir: "/nowhere/project",
      agentDir: "/nowhere/agent",
      platform: "linux",
      probe: () => true,
    });
    expect(settings.shortcuts.tasks.keyId).toBe("shift+down");
    expect(settings.shortcuts.release.keyId).toBe("ctrl+shift+b");
    expect(settings.sources["shortcuts.tasks"]).toBe("default");
    expect(settings.sources["shortcuts.release"]).toBe("default");
  });

  it("labels the door the way the status line always printed it", () => {
    expect(defaultShortcuts("linux").tasks.label).toBe("Shift+↓");
  });
});

describe("the KeyId a setting names", () => {
  it("accepts pi's four modifiers in any order, in one canonical spelling", () => {
    expect(parseShortcutKey("alt+shift+b", "settings.shortcuts.release")).toBe("shift+alt+b");
    expect(parseShortcutKey("shift+alt+b", "settings.shortcuts.release")).toBe("shift+alt+b");
    expect(parseShortcutKey("  ctrl+shift+b ", "settings.shortcuts.release")).toBe("ctrl+shift+b");
  });

  it("reads the three names a keyboard prints as pi's own", () => {
    expect(parseShortcutKey("option+shift+b", "settings.shortcuts.release")).toBe("shift+alt+b");
    expect(parseShortcutKey("cmd+b", "settings.shortcuts.release")).toBe("super+b");
    expect(parseShortcutKey("command+b", "settings.shortcuts.release")).toBe("super+b");
    expect(parseShortcutKey("win+b", "settings.shortcuts.release")).toBe("super+b");
  });

  it("names the key, what arrived and what is accepted when a modifier is not one", () => {
    expect(() => parseShortcutKey("hyper+b", "settings.shortcuts.release")).toThrow(
      /settings\.shortcuts\.release does not accept the modifier "hyper".*ctrl, shift, alt, super.*received "hyper\+b"/u,
    );
  });

  it("refuses the same modifier twice", () => {
    expect(() => parseShortcutKey("ctrl+ctrl+b", "settings.shortcuts.release")).toThrow(
      /names ctrl twice/u,
    );
    // An alias is the same modifier, so this is the same mistake spelled differently.
    expect(() => parseShortcutKey("alt+option+b", "settings.shortcuts.release")).toThrow(
      /names alt twice/u,
    );
  });

  it("refuses a base key pi cannot press", () => {
    expect(() => parseShortcutKey("ctrl+nope", "settings.shortcuts.release")).toThrow(
      /does not accept the key "nope".*received "ctrl\+nope"/u,
    );
  });

  it("refuses a value that is not a string", () => {
    expect(() => parseShortcutKey(42, "settings.shortcuts.release")).toThrow(/received 42/u);
  });

  it("writes a key for a person, calling alt option on macOS and drawing arrows", () => {
    expect(shortcutLabel("shift+alt+b", "linux")).toBe("Shift+Alt+B");
    expect(shortcutLabel("shift+alt+b", "win32")).toBe("Shift+Alt+B");
    expect(shortcutLabel("shift+alt+b", "darwin")).toBe("Shift+Option+B");
    expect(shortcutLabel("ctrl+shift+b", "darwin")).toBe("Ctrl+Shift+B");
    expect(shortcutLabel("shift+down", "linux")).toBe("Shift+↓");
    expect(shortcutLabel("super+up", "linux")).toBe("Super+↑");
  });
});

describe("a shortcut written into pretty-task.json", () => {
  it("keeps the file's own spelling while the parsed form is canonical", async () => {
    const projectDir = await projectWith({ shortcuts: { release: "option+shift+b" } });
    const settings = readSettings({
      env: {},
      projectDir,
      agentDir: "/nowhere/agent",
      platform: "linux",
      probe: () => true,
    });
    expect(settings.layers.project.shortcuts?.release).toBe("option+shift+b");
    expect(settings.shortcuts.release.keyId).toBe("shift+alt+b");
    expect(settings.sources["shortcuts.release"]).toBe("project");
  });

  it("fails the load with the file and the key in the message", () => {
    expect(() =>
      parseSettingsObject(
        { shortcuts: { tasks: "ctrl+nope" } },
        "/work/.pi/pretty-task.json",
        "linux",
      ),
    ).toThrow(
      /\/work\/\.pi\/pretty-task\.json: settings\.shortcuts\.tasks does not accept the key "nope"/u,
    );
  });

  it("ignores the flat spelling an older version wrote, and names the move to make", () => {
    const warnings: string[] = [];
    const layer = parseSettingsObject(
      { tasksShortcut: "ctrl+shift+b" },
      "/work/.pi/pretty-task.json",
      "linux",
      undefined,
      (message) => warnings.push(message),
    );
    // Not read, and not fatal: the value is skipped and the page says where it belongs.
    expect(layer.shortcuts).toBeUndefined();
    expect(warnings.join("\n")).toMatch(
      /\/work\/\.pi\/pretty-task\.json: settings\.tasksShortcut was ignored; it was renamed to settings\.shortcuts\.tasks, move the value there/u,
    );
  });

  it("refuses two keys that resolve to the same press", async () => {
    // pi's own conflict check compares lower-case strings, so it would read these as
    // two keys. The parsed forms are one key, and the plugin compares those.
    const projectDir = await projectWith({
      shortcuts: { tasks: "alt+shift+b", release: "shift+alt+b" },
    });
    expect(() =>
      readSettings({
        env: {},
        projectDir,
        agentDir: "/nowhere/agent",
        platform: "linux",
        probe: () => true,
      }),
    ).toThrow(
      /settings\.shortcuts\.tasks \(from project\) and settings\.shortcuts\.release \(from project\) are the same key "shift\+alt\+b"/u,
    );
  });

  it("takes effect on the next reload, because a registration cannot be undone", () => {
    expect(isReloadRequiredSetting("shortcuts.tasks")).toBe(true);
    expect(isReloadRequiredSetting("shortcuts.release")).toBe(true);
  });
});

describe("no environment variable", () => {
  it("offers no PI_PRETTY_TASK_* key for either shortcut", () => {
    // The ten frozen variables are the whole env surface; a shortcut has none, so the
    // map that names them has no entry here (ADR-0037).
    const settings = readSettings({
      env: {},
      agentDir: "/nowhere/agent",
      projectDir: "/nowhere/project",
      platform: "linux",
      probe: () => true,
    });
    expect(Object.keys(settings.sources)).toContain("shortcuts.release");
    expect(() =>
      readSettings({
        env: { PI_PRETTY_TASK_RELEASE_SHORTCUT: "alt+shift+b" },
        agentDir: "/nowhere/agent",
        projectDir: "/nowhere/project",
        platform: "linux",
        probe: () => false,
      }),
    ).toThrow(/PI_PRETTY_TASK_RELEASE_SHORTCUT is not a key this version reads/u);
  });
});
