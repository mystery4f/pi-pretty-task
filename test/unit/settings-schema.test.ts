/**
 * The JSON Schema is the single source the settings key list, the validation
 * errors and the settings page are generated from (ADR-0079): these tests read
 * that derivation directly instead of going through the panel.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  KNOWN_SETTING_KEYS,
  RELOAD_REQUIRED_SETTING_KEYS,
  readSettings,
  SETTING_ENV_BY_KEY,
  writeSettingsFile,
} from "../../src/config/settings.js";
import {
  isValidSettingValue,
  PRETTY_TASK_SCHEMA_ID,
  SETTING_LEAVES,
  settingLeaf,
} from "../../src/config/settings-schema.js";
import { makeTempDir } from "../support/processes.js";

const cleanup: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanup.length > 0) await cleanup.pop()?.();
});

describe("settings schema", () => {
  it("derives every key, environment variable and reload boundary from the schema", () => {
    expect(SETTING_LEAVES.map((leaf) => leaf.key)).toEqual([
      "outputCapBytes",
      "maxRunningTasks",
      "adoptForeground",
      "foregroundTimeoutSeconds",
      "notify",
      "retentionDays",
      "shell",
      "shellPath",
      "posixShell",
      "posixShellPath",
      "shortcuts.tasks",
      "shortcuts.release",
      "wakeBus.enabled",
      "panelHeight",
      "panelPosition",
    ]);
    expect(KNOWN_SETTING_KEYS).toEqual(SETTING_LEAVES.map((leaf) => leaf.key));
    expect(Object.keys(SETTING_ENV_BY_KEY)).toHaveLength(10);
    expect(SETTING_ENV_BY_KEY.outputCapBytes).toBe("PI_PRETTY_TASK_OUTPUT_CAP_BYTES");
    expect([...RELOAD_REQUIRED_SETTING_KEYS].sort()).toEqual([
      "adoptForeground",
      "retentionDays",
      "shortcuts.release",
      "shortcuts.tasks",
      "wakeBus.enabled",
    ]);
    for (const leaf of SETTING_LEAVES) {
      expect(leaf.label.length).toBeGreaterThan(0);
      expect(leaf.summary.length).toBeGreaterThan(0);
    }
  });

  it("validates a value against its schema leaf, not a second hand-written table", () => {
    expect(isValidSettingValue("outputCapBytes", 20971520)).toBe(true);
    expect(isValidSettingValue("outputCapBytes", 0)).toBe(false);
    expect(isValidSettingValue("outputCapBytes", "big")).toBe(false);
    expect(isValidSettingValue("maxRunningTasks", 1)).toBe(true);
    expect(isValidSettingValue("maxRunningTasks", 0)).toBe(false);
    // No upper bound in the schema, same as the old hand-written check.
    expect(isValidSettingValue("maxRunningTasks", 500)).toBe(true);
    expect(isValidSettingValue("notify", "on")).toBe(true);
    expect(isValidSettingValue("notify", "loud")).toBe(false);
    expect(isValidSettingValue("panelPosition", "overlay")).toBe(true);
    expect(isValidSettingValue("panelPosition", "side")).toBe(false);
    expect(() => settingLeaf("shortcuts.nope" as never)).toThrow(/no setting leaf/);
  });

  it("loads a file without $schema silently and stamps it in on the next write", async () => {
    const dir = await makeTempDir();
    cleanup.push(dir.dispose);
    const projectDir = join(dir.path, "project");
    const agentDir = join(dir.path, "agent");
    const file = join(projectDir, ".pi", "pretty-task.json");
    await mkdir(join(projectDir, ".pi"), { recursive: true });
    await mkdir(agentDir, { recursive: true });
    await writeFile(file, JSON.stringify({ settings: { maxRunningTasks: 5 } }));

    const read = readSettings({
      env: {},
      projectDir,
      agentDir,
      platform: "linux",
      probe: () => true,
    });
    expect(read.warnings).toEqual([]);
    expect(read.maxRunningTasks).toBe(5);

    await writeSettingsFile(file, { notify: "off" }, { platform: "linux", probe: () => true });
    const written = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
    expect(Object.keys(written)[0]).toBe("$schema");
    expect(written.$schema).toBe(PRETTY_TASK_SCHEMA_ID);
    expect(written.settings).toMatchObject({ maxRunningTasks: 5, notify: "off" });
  });
});
