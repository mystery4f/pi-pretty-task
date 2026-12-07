/**
 * The `/tasks` settings view (`mode = "settings"`, ADR-0029): inspect and edit the
 * eleven runtime settings across the four layers (`env` > `project` > `agent` > `default`),
 * see which layer owns each effective value, and write changes atomically to either
 * `<project>/.pi/pretty-task.json` or `$PI_CODING_AGENT_DIR/pretty-task.json`
 * without disturbing `"templates"` in the same file.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { truncateToWidth } from "@earendil-works/pi-tui";
import {
  isReloadRequiredSetting,
  isSettingShadowedByEnv,
  isShortcutSettingKey,
  layerValue,
  SETTING_ENV_BY_KEY,
  type SettingKey,
  type SettingScope,
  type SettingSource,
  type Settings,
  type SettingsFileLayer,
  type SettingsPatch,
} from "../../config/settings.js";
import { formatBytes } from "../../tasks/base/format.js";
import { parseShortcutKey, shortcutLabel } from "../../tasks/base/shortcut.js";
import {
  POSIX_SHELL_ENV,
  POSIX_SHELLS,
  SHELL_ENV,
  WINDOWS_SHELLS,
} from "../../tasks/process/shell.js";
import {
  fittedFooter,
  pad,
  SETTINGS_CAPTURE_KEYS,
  SETTINGS_EDIT_KEYS,
  SETTINGS_KEYS,
} from "./keys.js";
import type { PanelView } from "./view.js";

const KEY_COL_WIDTH = 26;
const VALUE_COL_WIDTH = 22;
const SOURCE_COL_WIDTH = 10;
const FILE_COL_WIDTH = 18;

const SETTING_SUMMARY: Readonly<Record<SettingKey, string>> = {
  outputCapBytes: "Maximum bytes kept in a process task's output file before it is stopped.",
  maxRunningTasks: "Maximum concurrent running process tasks in one session (children included).",
  notify: "Whether an ending task emits an OSC 9 terminal notification (on | off).",
  retentionDays: "Whole days a finished session's records and outputs are kept before pruning.",
  adoptForeground: "Whether built-in bash/powershell tools and ! commands are adopted (on | off).",
  foregroundTimeoutSeconds:
    "Whole seconds a foreground command waits before detaching to a background task (0 = off).",
  shell: "Default Windows shell for process tasks (bash | cmd).",
  shellPath: "Explicit Windows executable path for the configured shell (paired with shell).",
  posixShell: "Default POSIX shell for process tasks (bash | sh | inherit).",
  posixShellPath:
    "Explicit POSIX executable path for the configured posixShell (paired with posixShell).",
  "shortcuts.tasks": "Key that opens this panel: a pi KeyId such as shift+down (needs /reload).",
  "shortcuts.release":
    "Key that lets one waiting command go: a pi KeyId such as ctrl+shift+b (/reload).",
};

/** Keys visible on the settings page for the given snapshot's platform. */
export function visibleSettingKeys(settings: Settings): readonly SettingKey[] {
  return settingKeysForPlatform(settings.platform);
}

/** Whether pressing Enter on `key` cycles a closed set of values instead of opening text input. */
export function isCycleSettingKey(key: SettingKey): boolean {
  return key === "notify" || key === "adoptForeground" || key === "shell" || key === "posixShell";
}

/** Compute the patch that cycles an enum/toggle setting to its next allowed value. */
export function nextCycledSettingPatch(
  key: SettingKey,
  scope: SettingScope,
  settings: Settings,
): SettingsPatch {
  const layer = settings.layers[scope];
  const current = layerValue(layer, key) ?? layerValue(settings.effective, key);
  if (key === "notify") {
    return { notify: current === "off" ? "on" : "off" };
  }
  if (key === "adoptForeground") {
    return { adoptForeground: current === "on" ? "off" : "on" };
  }
  if (key === "shell") {
    const idx = WINDOWS_SHELLS.indexOf((current as "cmd" | "bash") ?? "bash");
    const next = WINDOWS_SHELLS[(idx + 1) % WINDOWS_SHELLS.length] ?? "bash";
    // Changing the shell in a file that also pinned a path for the old shell drops
    // the old path so the new shell resolves cleanly unless re-pinned.
    return layer.shellPath !== undefined ? { shell: next, shellPath: undefined } : { shell: next };
  }
  if (key === "posixShell") {
    const idx = POSIX_SHELLS.indexOf((current as "inherit" | "bash" | "sh") ?? "bash");
    const next = POSIX_SHELLS[(idx + 1) % POSIX_SHELLS.length] ?? "bash";
    return layer.posixShellPath !== undefined
      ? { posixShell: next, posixShellPath: undefined }
      : { posixShell: next };
  }
  return {};
}

/** Initial text shown when the user opens inline editing on `key`. */
export function initialDraftForSetting(
  key: SettingKey,
  scope: SettingScope,
  settings: Settings,
): string {
  const raw = layerValue(settings.layers[scope], key) ?? layerValue(settings.effective, key);
  return raw === undefined ? "" : String(raw);
}

/**
 * Parse the inline text draft for `key` into a patch for `writeSettingsFile`.
 * An empty draft clears the key from the target file; a `*ShellPath` edit automatically
 * includes the current effective `*Shell` when the target file has not set it yet.
 */
export function parseDraftSettingPatch(
  key: SettingKey,
  draft: string,
  scope: SettingScope,
  settings: Settings,
): SettingsPatch {
  const trimmed = draft.trim();
  if (isShortcutSettingKey(key)) {
    // Recorded or hand-edited, a shortcut is written in the one canonical spelling, and
    // a value that cannot be a key is refused here rather than at the next load.
    return trimmed === ""
      ? { [key]: undefined }
      : { [key]: parseShortcutKey(trimmed, `settings.${key}`) };
  }
  if (trimmed === "") {
    return { [key]: undefined };
  }
  if (
    key === "outputCapBytes" ||
    key === "maxRunningTasks" ||
    key === "retentionDays" ||
    key === "foregroundTimeoutSeconds"
  ) {
    const num = Number(trimmed);
    return { [key]: num as never };
  }
  if (key === "shellPath") {
    const shell = settings.layers[scope].shell ?? settings.effective.shell ?? "bash";
    return { shell, shellPath: trimmed };
  }
  if (key === "posixShellPath") {
    const posixShell = settings.layers[scope].posixShell ?? settings.effective.posixShell ?? "bash";
    return { posixShell, posixShellPath: trimmed };
  }
  return { [key]: trimmed as never };
}

/** Which environment variable is shadowing `key`, or `undefined` when not shadowed by env. */
export function shadowingEnvVar(key: SettingKey, settings: Settings): string | undefined {
  if (settings.sources[key] === "env") return SETTING_ENV_BY_KEY[key];
  if (key === "shellPath" && settings.sources.shell === "env") return SHELL_ENV;
  if (key === "posixShellPath" && settings.sources.posixShell === "env") return POSIX_SHELL_ENV;
  return undefined;
}

/** Build the status notice shown after saving or clearing `key` in `scope`. */
export function formatSettingSavedNotice(
  key: SettingKey,
  scope: SettingScope,
  cleared: boolean,
  settings: Settings,
): string {
  const targetFile =
    scope === "project" ? settings.templatePaths.projectFile : settings.templatePaths.agentFile;
  const action = cleared
    ? `Cleared settings.${key} from ${scope} (${targetFile})`
    : `Saved settings.${key} = ${formatRawValue(key, layerValue(settings.layers[scope], key), settings.platform)} to ${scope} (${targetFile})`;
  const shadowedBy = shadowingEnvVar(key, settings);
  const reload = isReloadRequiredSetting(key) ? " · requires /reload" : " · active immediately";
  const shadow = shadowedBy !== undefined ? ` · shadowed by ${shadowedBy} in env` : "";
  return `${action}${reload}${shadow}`;
}

function formatRawValue(key: SettingKey, value: unknown, platform: NodeJS.Platform): string {
  if (value === undefined) return "auto (default)";
  if (key === "outputCapBytes" && typeof value === "number") {
    return `${String(value)} (${formatBytes(value)})`;
  }
  if (key === "foregroundTimeoutSeconds" && typeof value === "number") {
    return value === 0 ? "0 (off)" : `${String(value)}s`;
  }
  if (key === "retentionDays" && typeof value === "number") {
    return `${String(value)}d`;
  }
  // A shortcut reads as the key a person presses, the way `/hotkeys` prints it.
  if (isShortcutSettingKey(key) && typeof value === "string") return shortcutLabel(value, platform);
  return typeof value === "string" ? value : String(value);
}

function sourceBadge(panel: PanelView, source: SettingSource): string {
  const label = pad(`[${source}]`, SOURCE_COL_WIDTH);
  if (source === "env") return panel.theme.fg("warning", label);
  if (source === "project" || source === "agent") return panel.theme.fg("accent", label);
  return panel.theme.fg("dim", label);
}

/** Render the `mode = "settings"` page inside the panel frame. */
export function renderSettingsView(panel: PanelView, width: number): string[] {
  const theme = panel.theme;
  const settings = panel.currentSettings();
  const keys = visibleSettingKeys(settings);
  const scope = panel.settingsScope;
  const targetFile =
    scope === "project" ? settings.templatePaths.projectFile : settings.templatePaths.agentFile;

  const projectChip =
    scope === "project"
      ? theme.bold(theme.fg("accent", "[project: .pi/pretty-task.json]"))
      : theme.fg("dim", " project: .pi/pretty-task.json ");
  const agentChip =
    scope === "agent"
      ? theme.bold(theme.fg("accent", `[agent: ${settings.templatePaths.agentFile}]`))
      : theme.fg("dim", ` agent: ${settings.templatePaths.agentFile} `);

  const title = `SETTINGS · target: ${scope} (${targetFile})`;
  const subtitle =
    "precedence: env > project (.pi/pretty-task.json) > agent (pretty-task.json) > default";

  const body: string[] = [` Target file (t): ${projectChip}  │  ${agentChip}`];

  // A key this version does not read is skipped, not fatal (ADR-0029, 修订 2026-12-07):
  // the page is where the person who owns the file finds out, so the line sits above the
  // table where a settings edit is about to happen.
  for (const warning of settings.warnings) {
    body.push(
      ` ${theme.fg("warning", truncateToWidth(`⚠ ${warning}`, Math.max(1, width - 3), "…", false))}`,
    );
  }

  body.push(
    ` ${theme.fg("dim", `${pad("KEY", KEY_COL_WIDTH + 2)}${pad("EFFECTIVE", VALUE_COL_WIDTH)}${pad("SOURCE", SOURCE_COL_WIDTH)}${pad(`${scope.toUpperCase()} FILE`, FILE_COL_WIDTH)}APPLY`)}`,
  );

  const onTemplates = panel.onTemplateList();
  const selectedIndex = Math.min(keys.length - 1, Math.max(0, panel.settingsIndex));
  let rowIndex = 0;
  for (const group of settingGroups(settings.platform)) {
    // A heading is drawn, never landed on: the cursor walks keys only (ADR-0039).
    body.push(` ${theme.fg("dim", group.title)}`);
    for (const key of group.keys) {
      const isSelected = rowIndex === selectedIndex;
      const pointer = isSelected ? theme.fg("accent", "▸") : " ";
      // The group indent is the pointer cell (` ▸ ` / `   `), the way the TEMPLATES
      // block is drawn: a two-space prefix would push the longest key name
      // (`foregroundTimeoutSeconds`, 24 cells) into the EFFECTIVE column.
      const keyText = key;
      const keyCell = isSelected
        ? theme.bold(theme.fg("accent", pad(keyText, KEY_COL_WIDTH)))
        : pad(keyText, KEY_COL_WIDTH);

      const effectiveText =
        isSelected && panel.settingsEditing
          ? panel.settingsDraft === "" && panel.settingsCapturing
            ? "[press a key…]"
            : `[${isShortcutSettingKey(key) && panel.settingsDraft !== "" ? shortcutLabel(panel.settingsDraft, settings.platform) : panel.settingsDraft}▏]`
          : formatRawValue(key, layerValue(settings.effective, key), settings.platform);
      const valueCell =
        isSelected && panel.settingsEditing
          ? theme.bold(theme.fg("accent", pad(effectiveText, VALUE_COL_WIDTH)))
          : pad(effectiveText, VALUE_COL_WIDTH);

      const badge = sourceBadge(panel, settings.sources[key]);
      const fileRaw = layerValue(settings.layers[scope], key);
      const fileText =
        fileRaw === undefined ? "—" : formatRawValue(key, fileRaw, settings.platform);
      const fileCell =
        fileRaw === undefined
          ? theme.fg("dim", pad(fileText, FILE_COL_WIDTH))
          : pad(fileText, FILE_COL_WIDTH);

      const shadowed = isSettingShadowedByEnv(key, settings);
      const reload = isReloadRequiredSetting(key);
      const tags: string[] = [
        reload ? theme.fg("warning", "requires /reload") : theme.fg("success", "live"),
      ];
      if (shadowed) {
        // The column has ~27 cells: the variable's name goes on the line below, not here.
        tags.push(theme.fg("warning", "⚠ env"));
      }

      body.push(` ${pointer} ${keyCell}${valueCell}${badge}${fileCell}${tags.join(" · ")}`);
      rowIndex += 1;
    }
  }

  // The template list is one more row the cursor may rest on (ADR-0029): it names every
  // template of the merged catalog and the command each one runs; `d` there removes the
  // one under the inner cursor from the target file.
  const templates = [...panel.currentTemplates().templates];
  if (templates.length > 0) {
    body.push(
      theme.fg(
        "dim",
        ` ${pad("TEMPLATES", KEY_COL_WIDTH)}${pad("command", VALUE_COL_WIDTH)}${pad("", SOURCE_COL_WIDTH + FILE_COL_WIDTH)}`,
      ),
    );
    for (const [i, [name, template]] of templates.entries()) {
      const isSelected = onTemplates && i === panel.templateIndex;
      const pointer = isSelected ? theme.fg("accent", "▸") : " ";
      const nameCell = isSelected
        ? theme.bold(theme.fg("accent", pad(name, KEY_COL_WIDTH)))
        : pad(name, KEY_COL_WIDTH);
      // A command that fills the column keeps one space before `d remove`, and the
      // ellipsis says it was cut instead of ending in a half-written argument.
      const commandCell = pad(
        truncateToWidth(template.command.replace(/\s+/g, " "), VALUE_COL_WIDTH - 2, "…", false),
        VALUE_COL_WIDTH - 1,
      );
      body.push(` ${pointer} ${nameCell}${commandCell} ${theme.fg("dim", "d remove")}`);
    }
  }

  // The block below describes a setting; the template list has none.
  const selectedKey = onTemplates ? undefined : keys[selectedIndex];
  if (selectedKey !== undefined) {
    // A key with no environment variable says so: the two shortcuts are JSON only,
    // because the ten `PI_PRETTY_TASK_*` variables are frozen (ADR-0037).
    const envName = SETTING_ENV_BY_KEY[selectedKey] ?? "JSON only, no PI_PRETTY_TASK_* variable";
    const shadowedBy = shadowingEnvVar(selectedKey, settings);
    body.push("");
    body.push(
      ` ${theme.bold(selectedKey)} ${theme.fg("dim", `(${envName})`)} — ${SETTING_SUMMARY[selectedKey]}`,
    );
    body.push(
      ` ${theme.fg("dim", "Layers:")} env=${formatLayerEntry(selectedKey, settings.layers.env)} · project=${formatLayerEntry(selectedKey, settings.layers.project)} · agent=${formatLayerEntry(selectedKey, settings.layers.agent)} · default=${formatLayerEntry(selectedKey, settings.layers.default)}`,
    );
    if (shadowedBy !== undefined) {
      body.push(
        ` ${theme.fg("warning", `⚠ ${shadowedBy} is set in process.env: ${scope} edits save but stay inactive.`)}`,
      );
    }
  }
  if (panel.notice !== undefined) {
    body.push(` ${theme.fg("warning", panel.notice)}`);
  }

  const footer = fittedFooter(
    panel.settingsCapturing
      ? SETTINGS_CAPTURE_KEYS
      : panel.settingsEditing
        ? SETTINGS_EDIT_KEYS
        : SETTINGS_KEYS,
    Math.max(1, width - 3),
  );
  return panel.frame(title, subtitle, body, footer, width);
}

function formatLayerEntry(key: SettingKey, layer: SettingsFileLayer): string {
  const value = layerValue(layer, key);
  return value === undefined ? "—" : JSON.stringify(value);
}

/** One group of the settings page: a heading and the keys printed under it (ADR-0039). */
export interface SettingGroup {
  readonly title: string;
  readonly keys: readonly SettingKey[];
}

/**
 * The settings page as groups: process limits, notifications and cleanup, the shell
 * commands run in, and the two shortcut keys. This list is also the cursor order,
 * because `settingKeysForPlatform` is it flattened — a group heading is drawn, never
 * landed on.
 */
export function settingGroups(platform: NodeJS.Platform): readonly SettingGroup[] {
  return [
    {
      title: "PROCESS",
      keys: ["outputCapBytes", "maxRunningTasks", "adoptForeground", "foregroundTimeoutSeconds"],
    },
    { title: "NOTIFICATIONS & RETENTION", keys: ["notify", "retentionDays"] },
    {
      title: "SHELL",
      keys: platform === "win32" ? ["shell", "shellPath"] : ["posixShell", "posixShellPath"],
    },
    { title: "SHORTCUTS", keys: ["shortcuts.tasks", "shortcuts.release"] },
  ];
}

/** Setting keys applicable to the given platform (hiding the other platform's shell pair). */
export function settingKeysForPlatform(platform: NodeJS.Platform): readonly SettingKey[] {
  return settingGroups(platform).flatMap((group) => group.keys);
}
