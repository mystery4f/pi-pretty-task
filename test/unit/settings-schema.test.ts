/**
 * The JSON Schema is the single source the settings key list, the validation
 * errors and the settings page are generated from (ADR-0079, ADR-0080): these
 * tests read that derivation directly instead of going through the panel.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { spawnSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, expectTypeOf, it } from "vitest";
import schemaDocument from "../../src/config/pretty-task.schema.json" with { type: "json" };
import {
  DEFAULT_FOREGROUND_TIMEOUT_SECONDS,
  DEFAULT_MAX_RUNNING_TASKS,
  DEFAULT_OUTPUT_CAP_BYTES,
  DEFAULT_PANEL_HEIGHT_ROWS,
  DEFAULT_PANEL_POSITION,
  DEFAULT_RETENTION_DAYS,
  KNOWN_SETTING_KEYS,
  layerValue,
  MAX_FOREGROUND_TIMEOUT_SECONDS,
  MAX_PANEL_HEIGHT_ROWS,
  MIN_PANEL_HEIGHT_ROWS,
  PANEL_POSITIONS,
  RELOAD_REQUIRED_SETTING_KEYS,
  readSettings,
  SETTING_ENV_BY_KEY,
  type SettingKey,
  writeSettingsFile,
} from "../../src/config/settings.js";
import {
  isValidSettingValue,
  leafAppliesToPlatform,
  PRETTY_TASK_SCHEMA_ID,
  SETTING_GROUPS,
  SETTING_LEAVES,
  settingLeaf,
} from "../../src/config/settings-schema.js";
import { settingGroups } from "../../src/ui/panel/settings-view.js";
import { makeTempDir } from "../support/processes.js";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

type SchemaSettings = typeof schemaDocument.properties.settings.properties;
type NestedSchemaGroups = {
  [K in keyof SchemaSettings]: SchemaSettings[K] extends { properties: Record<string, unknown> }
    ? K
    : never;
}[keyof SchemaSettings];
type TopLevelSchemaKeys = Exclude<keyof SchemaSettings, NestedSchemaGroups>;
type TopLevelSettingKeys = Exclude<SettingKey, `${string}.${string}`>;
type ShortcutSchemaKeys = keyof SchemaSettings["shortcuts"]["properties"];
type WakeBusSchemaKeys = keyof SchemaSettings["wakeBus"]["properties"];

const cleanup: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanup.length > 0) await cleanup.pop()?.();
});

/** Every leaf key the raw schema JSON declares, nested objects dotted. */
function flattenedSchemaKeys(): string[] {
  const settings = schemaDocument.properties.settings as unknown as {
    properties: Record<string, { properties?: Record<string, unknown>; "x-group"?: string }>;
  };
  const keys: string[] = [];
  const walk = (
    properties: Record<string, { properties?: Record<string, unknown>; "x-group"?: string }>,
    prefix: string,
  ): void => {
    for (const [name, node] of Object.entries(properties)) {
      const key = prefix === "" ? name : `${prefix}.${name}`;
      if (node.properties !== undefined && node["x-group"] === undefined) {
        walk(node.properties as Record<string, { properties?: Record<string, unknown> }>, key);
      } else {
        keys.push(key);
      }
    }
  };
  walk(settings.properties, "");
  return keys;
}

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

  it("declares the six schema groups in order and drives the settings page from them", () => {
    expect(
      SETTING_GROUPS.map((group) => ({ id: group.id, title: group.title, tab: group.tab })),
    ).toEqual([
      { id: "process", title: "PROCESS", tab: "Process" },
      { id: "notify", title: "NOTIFICATIONS & RETENTION", tab: "Notifications" },
      { id: "shell", title: "SHELL", tab: "Shell" },
      { id: "shortcuts", title: "SHORTCUTS", tab: "Shortcuts" },
      { id: "wakebus", title: "WAKE BUS", tab: "Wake bus" },
      { id: "panel", title: "PANEL", tab: "Panel" },
    ]);
    for (const platform of ["linux", "win32"] as const) {
      const visible = SETTING_LEAVES.filter((leaf) => leafAppliesToPlatform(leaf, platform));
      const groups = settingGroups(platform);
      expect(groups.map((group) => ({ id: group.id, title: group.title, tab: group.tab }))).toEqual(
        SETTING_GROUPS.filter((group) => visible.some((leaf) => leaf.group === group.id)).map(
          (group) => ({ id: group.id, title: group.title, tab: group.tab }),
        ),
      );
      expect(groups.flatMap((group) => group.keys)).toEqual(visible.map((leaf) => leaf.key));
      for (const group of groups) {
        expect(group.keys.every((key) => settingLeaf(key).group === group.id)).toBe(true);
      }
    }
  });

  it("keeps schema JSON keys and SettingKey in lockstep", () => {
    // Type-level guard: JSON imports preserve property names, so a key added to
    // the schema without a matching union member (or vice versa) fails to compile.
    expectTypeOf<TopLevelSchemaKeys>().toEqualTypeOf<TopLevelSettingKeys>();
    expectTypeOf<`shortcuts.${ShortcutSchemaKeys & string}`>().toEqualTypeOf<
      Extract<SettingKey, `shortcuts.${string}`>
    >();
    expectTypeOf<`wakeBus.${WakeBusSchemaKeys & string}`>().toEqualTypeOf<
      Extract<SettingKey, `wakeBus.${string}`>
    >();
    // Runtime guard: the flattened schema leaves are exactly the known keys, in order.
    expect(flattenedSchemaKeys()).toEqual([...KNOWN_SETTING_KEYS]);
  });

  it("derives runtime defaults and exported constants from schema defaults and bounds", async () => {
    expect(DEFAULT_RETENTION_DAYS).toBe(settingLeaf("retentionDays").default);
    expect(DEFAULT_FOREGROUND_TIMEOUT_SECONDS).toBe(
      settingLeaf("foregroundTimeoutSeconds").default,
    );
    expect(MAX_FOREGROUND_TIMEOUT_SECONDS).toBe(
      settingLeaf("foregroundTimeoutSeconds").schema.maximum,
    );
    expect(DEFAULT_PANEL_HEIGHT_ROWS).toBe(settingLeaf("panelHeight").default);
    expect(MIN_PANEL_HEIGHT_ROWS).toBe(settingLeaf("panelHeight").schema.minimum);
    expect(MAX_PANEL_HEIGHT_ROWS).toBe(settingLeaf("panelHeight").schema.maximum);
    expect(DEFAULT_PANEL_POSITION).toBe(settingLeaf("panelPosition").default);
    expect(PANEL_POSITIONS).toEqual(settingLeaf("panelPosition").values);
    expect(DEFAULT_OUTPUT_CAP_BYTES).toBe(settingLeaf("outputCapBytes").default);
    expect(DEFAULT_MAX_RUNNING_TASKS).toBe(settingLeaf("maxRunningTasks").default);

    for (const platform of ["linux", "win32"] as const) {
      const dir = await makeTempDir();
      cleanup.push(dir.dispose);
      const projectDir = join(dir.path, "project");
      const agentDir = join(dir.path, "agent");
      await mkdir(projectDir, { recursive: true });
      await mkdir(agentDir, { recursive: true });
      const env =
        platform === "win32"
          ? {
              PI_PRETTY_TASK_SHELL: "bash",
              PI_PRETTY_TASK_SHELL_PATH: "C:\\Program Files\\Git\\bin\\bash.exe",
            }
          : {};
      const read = readSettings({
        env,
        projectDir,
        agentDir,
        platform,
        probe: () => true,
      });
      for (const leaf of SETTING_LEAVES) {
        if (!leafAppliesToPlatform(leaf, platform) || leaf.default === undefined) continue;
        const key = leaf.key as SettingKey;
        expect(layerValue(read.layers.default, key)).toEqual(leaf.default);
        expect(layerValue(read.effective, key)).toEqual(leaf.default);
      }
    }
  });

  it("keeps docs/configuration.md's generated settings table in sync with the schema", () => {
    const result = spawnSync(process.execPath, ["scripts/sync-settings-table.mjs", "--check"], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    });
    expect(result.status, result.stderr).toBe(0);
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
