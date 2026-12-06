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
import {
  readSettings,
  type Settings,
  settingGroups,
  settingKeysForPlatform,
  writeSettingsFile,
} from "../../src/tasks/base/settings.js";
import { defaultShortcuts } from "../../src/tasks/base/shortcut.js";
import { visibleSettingKeys } from "../../src/ui/panel/settings-view.js";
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

  it("draws the headings and indents the rows under them without moving a column", () => {
    const panel = makePanel(freshSettings(), []);
    panel.handleInput("s");
    const lines = panel.render(120);
    const text = lines.join("\n");
    for (const title of ["PROCESS", "NOTIFICATIONS & RETENTION", "SHELL", "SHORTCUTS"]) {
      expect(text).toContain(title);
    }
    const header = lines.find((line) => line.includes("EFFECTIVE") && line.includes("SOURCE"));
    expect(header).toBeDefined();
    const valueColumn = (header as string).indexOf("EFFECTIVE");
    const indented = lines.find((line) => line.includes("shortcuts.tasks"));
    expect(indented).toBeDefined();
    // The row is indented inside its own cell, so the value still starts on the header's
    // column: indentation is a prefix, not a column shift.
    expect((indented as string).slice(valueColumn, valueColumn + 12).trim()).toBe("Shift+↓");
    const flatRow = lines.find((line) => line.includes("outputCapBytes"));
    expect((flatRow as string).slice(valueColumn).trimStart().startsWith("20971520")).toBe(true);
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
    // Above the table: a warning under ten rows is a warning nobody scrolls to.
    expect(lines.findIndex((line) => line.includes("settings.notifyy"))).toBeLessThan(
      lines.findIndex((line) => line.includes("EFFECTIVE")),
    );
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
