/**
 * The settings page after ADR-0039: four groups instead of one flat table, dotted
 * shortcut paths in the file and on screen, and a shortcut row that records a real
 * keypress instead of reading typed text.
 *
 * The keypresses here are the terminal's own bytes: `CSI 98;4u` is what a Kitty-mode
 * terminal sends for `alt+shift+b` (ADR-0037's measurement table), so the capture path
 * is exercised through pi-tui's `parseKey`, not through a hand-built KeyId.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readSettings, type Settings, writeSettingsFile } from "../../src/config/settings.js";
import { defaultShortcuts } from "../../src/tasks/base/shortcut.js";
import {
  settingGroups,
  settingKeysForPlatform,
  settingKeysForTab,
  visibleSettingKeys,
} from "../../src/ui/panel/settings-view.js";
import { TasksPanel } from "../../src/ui/panel/tasks-panel.js";
import { makeTempDir } from "../support/processes.js";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const dispose of cleanups.splice(0)) await dispose();
});

/** The settings a fresh linux install resolves: no file, no environment. */
function freshSettings(): Settings {
  return readSettings({
    env: {},
    agentDir: "/nowhere/agent",
    platform: "linux",
    probe: () => true,
  });
}

/** A panel on that snapshot, collecting every settings patch it writes. */
function makePanel(settings: Settings, writes: Array<Record<string, unknown>>): TasksPanel {
  return new TasksPanel({
    tui: { requestRender: () => undefined, terminal: { rows: 60 } },
    theme: {
      fg: (_c: string, t: string) => t,
      bg: (_c: string, t: string) => t,
      bold: (t: string) => t,
      italic: (t: string) => t,
      underline: (t: string) => t,
      inverse: (t: string) => t,
      strikethrough: (t: string) => t,
    } as never,
    done: () => undefined,
    refreshMs: 0,
    source: {
      shortcuts: defaultShortcuts("linux"),
      list: async () => [],
      tail: async () => undefined,
      stop: async () => undefined,
      settings: () => settings,
      updateSettings: async (_scope, patch) => {
        writes.push(patch as Record<string, unknown>);
        return settings;
      },
    },
  }) as never;
}

describe("the settings page in groups", () => {
  it("prints one heading per group, and the same keys the cursor walks", () => {
    const settings = freshSettings();
    const titles = settingGroups("linux").map((group) => group.title);
    expect(titles).toEqual(["PROCESS", "NOTIFICATIONS & RETENTION", "SHELL", "SHORTCUTS"]);
    // The group list is the cursor order, not a second copy of it.
    expect(settingGroups("linux").flatMap((group) => group.keys)).toEqual(
      settingKeysForPlatform("linux"),
    );
    expect(visibleSettingKeys(settings)).toEqual(settingKeysForPlatform("linux"));
  });

  it("shows a tab per group, a heading per group, and the effective value on each row", () => {
    const panel = makePanel(freshSettings(), []);
    panel.handleInput("s");
    const lines = panel.render(120);
    const text = lines.join("\n");
    for (const title of ["PROCESS", "NOTIFICATIONS & RETENTION", "SHELL", "SHORTCUTS"]) {
      expect(text).toContain(title);
    }
    // One line per setting: label on the left, effective value beside it (ADR-0047).
    expect(lines.find((line) => line.includes("Panel shortcut"))).toContain("Shift+↓");
    expect(lines.find((line) => line.includes("Output cap"))).toContain("20971520");
  });

  it("prints an ignored key above the table, where the file's owner sees it", () => {
    const settings: Settings = {
      ...freshSettings(),
      warnings: [
        "/p/.pi/pretty-task.json: settings.notifyy was ignored; it is not a key this version reads",
      ],
    };
    const panel = makePanel(settings, []);
    panel.handleInput("s");
    const lines = panel.render(120);
    expect(lines.join("\n")).toContain("settings.notifyy was ignored");
    // Above the search line: a warning under ten rows is a warning nobody scrolls to.
    const searchRow = lines.findIndex((line) => line.includes("│ > "));
    expect(searchRow).toBeGreaterThan(-1);
    expect(lines.findIndex((line) => line.includes("settings.notifyy"))).toBeLessThan(searchRow);
  });

  it("never lands the cursor on a heading", async () => {
    const panel = makePanel(freshSettings(), []);
    panel.handleInput("s");
    const keys = visibleSettingKeys(freshSettings());
    for (let i = 0; i < keys.length + 1; i += 1) panel.handleInput("\u001b[B");
    await panel.settle();
    // Walking past the last key is clamped there: a heading is never a stop.
    // No templates here, so the last key is the last stop.
    expect(panel.settingsIndex).toBe(keys.length - 1);
  });
});

describe("recording a shortcut key by pressing it", () => {
  it("takes the bytes a Kitty terminal sends for alt+shift+b", async () => {
    const settings = freshSettings();
    const writes: Array<Record<string, unknown>> = [];
    const panel = makePanel(settings, writes);
    panel.handleInput("s");
    await panel.settle();
    panel.settingsIndex = visibleSettingKeys(settings).indexOf("shortcuts.release");
    panel.activateSelectedSetting();
    expect(panel.settingsCapturing).toBe(true);

    // The press goes through the panel's own input routing, not straight to the handler.
    panel.handleInput("\u001b[98;4u");
    expect(panel.settingsDraft).toBe("shift+alt+b");
    expect(panel.notice === undefined || !panel.notice.includes("Esc")).toBe(true);

    panel.commitSettingEdit();
    await panel.settle();
    expect(writes.at(-1)).toEqual({ "shortcuts.release": "shift+alt+b" });
    expect(panel.settingsCapturing).toBe(false);
  });

  it("keeps the row open with a notice when the press is one pi cannot read", async () => {
    const panel = makePanel(freshSettings(), []);
    panel.handleInput("s");
    panel.settingsIndex = visibleSettingKeys(freshSettings()).indexOf("shortcuts.release");
    panel.activateSelectedSetting();
    panel.handleInput("not-a-key-sequence");
    expect(panel.settingsDraft).toBe("");
    expect(panel.notice).toContain("not a key pi can read");
    expect(panel.settingsCapturing).toBe(true);
  });

  it("refuses the other shortcut's press, because one press cannot do both", async () => {
    const panel = makePanel(freshSettings(), []);
    panel.handleInput("s");
    panel.settingsIndex = visibleSettingKeys(freshSettings()).indexOf("shortcuts.release");
    panel.activateSelectedSetting();
    // `shift+down` is the panel key on a fresh install; recording it on the release row
    // would leave one of the two dead.
    panel.handleInput("\u001b[1;2B");
    expect(panel.settingsDraft).toBe("");
    expect(panel.notice).toContain("is the other shortcut's key");
  });

  it("drops the capture on Esc and saves nothing", async () => {
    const writes: Array<Record<string, unknown>> = [];
    const panel = makePanel(freshSettings(), writes);
    const settings = freshSettings();
    panel.handleInput("s");
    panel.settingsIndex = visibleSettingKeys(settings).indexOf("shortcuts.release");
    panel.activateSelectedSetting();
    panel.handleInput("\u001b[98;4u");
    panel.handleInput("\u001b");
    await panel.settle();
    expect(panel.settingsEditing).toBe(false);
    expect(panel.settingsCapturing).toBe(false);
    expect(writes).toHaveLength(0);
  });
});

describe("the file the page writes", () => {
  it("nests a shortcut under shortcuts and keeps its sibling", async () => {
    const dir = await makeTempDir();
    cleanups.push(dir.dispose.bind(dir));
    await mkdir(join(dir.path, ".pi"), { recursive: true });
    const file = join(dir.path, ".pi", "pretty-task.json");
    await writeFile(
      file,
      `${JSON.stringify({ settings: { shortcuts: { release: "alt+shift+b" } } }, null, 2)}\n`,
      "utf8",
    );

    await writeSettingsFile(
      file,
      { "shortcuts.tasks": "ctrl+shift+t" },
      { platform: "linux", probe: () => true },
    );

    const written = JSON.parse(await readFile(file, "utf8")) as {
      settings: { shortcuts: Record<string, string> };
    };
    expect(written.settings.shortcuts).toEqual({
      tasks: "ctrl+shift+t",
      release: "alt+shift+b",
    });
  });

  it("removes one leaf and leaves the other, then drops an empty block", async () => {
    const dir = await makeTempDir();
    cleanups.push(dir.dispose.bind(dir));
    await mkdir(join(dir.path, ".pi"), { recursive: true });
    const file = join(dir.path, ".pi", "pretty-task.json");
    await writeFile(
      file,
      `${JSON.stringify({ settings: { shortcuts: { tasks: "shift+down", release: "alt+shift+b" } } }, null, 2)}\n`,
      "utf8",
    );

    await writeSettingsFile(file, { "shortcuts.tasks": undefined }, { platform: "linux" });
    const once = JSON.parse(await readFile(file, "utf8")) as {
      settings: { shortcuts?: Record<string, string> };
    };
    expect(once.settings.shortcuts).toEqual({ release: "alt+shift+b" });

    await writeSettingsFile(file, { "shortcuts.release": undefined }, { platform: "linux" });
    const twice = JSON.parse(await readFile(file, "utf8")) as { settings: Record<string, unknown> };
    expect(twice.settings?.shortcuts).toBeUndefined();
  });
});

describe("the settings page's search, tabs and keys (ADR-0047)", () => {
  it("treats a typed character as search text, never as a command", async () => {
    const panel = makePanel(freshSettings(), []);
    panel.handleInput("s");
    await panel.settle();
    // `t` used to switch the target file; it is a letter in the query now.
    panel.handleInput("t");
    await panel.settle();
    expect(panel.settingsQuery).toBe("t");
    expect(panel.settingsScope).toBe("project");
    panel.handleInput("\u007f");
    await panel.settle();
    expect(panel.settingsQuery).toBe("");
  });

  it("filters the rows by key, label and summary", () => {
    const settings = freshSettings();
    expect(settingKeysForTab(settings, "all", "retention")).toEqual(["retentionDays"]);
    expect(settingKeysForTab(settings, "all", "output cap")).toEqual(["outputCapBytes"]);
    expect(settingKeysForTab(settings, "all", "nothing-matches-this")).toEqual([]);
  });

  it("walks tabs with Tab, switches the target file with ctrl+t and closes with Esc", async () => {
    const panel = makePanel(freshSettings(), []);
    panel.handleInput("s");
    await panel.settle();
    expect(panel.settingsTab).toBe("all");
    panel.handleInput("\t");
    expect(panel.settingsTab).toBe("process");
    panel.handleInput("\t");
    expect(panel.settingsTab).toBe("notify");
    panel.handleInput("\u0014");
    await panel.settle();
    expect(panel.settingsScope).toBe("agent");
    panel.handleInput("\u001b");
    await panel.settle();
    expect(panel.mode).toBe("list");
  });

  it("cycles a toggle with Enter and reports a key that is already the default", async () => {
    const settings = freshSettings();
    const writes: Array<Record<string, unknown>> = [];
    const panel = makePanel(settings, writes);
    panel.handleInput("s");
    await panel.settle();
    panel.settingsIndex = visibleSettingKeys(settings).indexOf("notify");
    panel.handleInput("\r");
    await panel.settle();
    expect(writes.at(-1)).toEqual({ notify: "off" });
    panel.handleInput("\u001br");
    await panel.settle();
    // The project file never held `notify`, so alt+r saves nothing and says so.
    expect(writes).toHaveLength(1);
    expect(panel.notice).toContain("already using its default");
  });

  it("resets a key to its default with alt+r, in the list and while editing", async () => {
    const dir = await makeTempDir();
    cleanups.push(dir.dispose.bind(dir));
    const projectDir = join(dir.path, "project");
    const agentDir = join(dir.path, "agent");
    await mkdir(join(projectDir, ".pi"), { recursive: true });
    await writeFile(
      join(projectDir, ".pi", "pretty-task.json"),
      `${JSON.stringify({ settings: { notify: "off", retentionDays: 7 } }, null, 2)}\n`,
      "utf8",
    );
    const settings = readSettings({
      env: {},
      projectDir,
      agentDir,
      platform: "linux",
      probe: () => true,
    });
    const writes: Array<Record<string, unknown>> = [];
    const panel = makePanel(settings, writes);
    panel.handleInput("s");
    await panel.settle();

    // From the selected row: the key leaves the project file and falls back to the default.
    panel.settingsIndex = visibleSettingKeys(settings).indexOf("notify");
    panel.handleInput("\u001br");
    await panel.settle();
    expect(writes.at(-1)).toEqual({ notify: undefined });
    expect(panel.notice).toContain("Reset settings.notify");
    expect(panel.notice).toContain("project");

    // While editing: the draft is dropped and the reset still happens (no Esc first).
    panel.settingsIndex = visibleSettingKeys(settings).indexOf("retentionDays");
    panel.handleInput("\r");
    panel.handleInput("30");
    expect(panel.settingsEditing).toBe(true);
    panel.handleInput("\u001br");
    await panel.settle();
    expect(panel.settingsEditing).toBe(false);
    expect(writes.at(-1)).toEqual({ retentionDays: undefined });
  });
});
