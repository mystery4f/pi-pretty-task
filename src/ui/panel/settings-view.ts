/**
 * The `/pretty-task-tasks` settings view (`mode = "settings"`).
 *
 * One schema table drives the page (ADR-0047): each setting carries its label,
 * description, control kind, allowed values and group, so the tab bar, the rows,
 * the search filter and the cycle/edit behaviour all read the same data. Values
 * still resolve through the four layers (`env` > `project` > `agent` > `default`,
 * ADR-0029), and every write goes to the target file the header names.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import type { Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import {
  isReloadRequiredSetting,
  isShortcutSettingKey,
  layerValue,
  MAX_PANEL_HEIGHT_ROWS,
  MIN_PANEL_HEIGHT_ROWS,
  PANEL_POSITIONS,
  SETTING_ENV_BY_KEY,
  type SettingKey,
  type SettingScope,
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
  SETTINGS_TEMPLATE_KEYS,
} from "./keys.js";
import { FRAME_ROWS, type SettingsTab } from "./model.js";
import type { PanelView } from "./view.js";

/** The label column: one-cell indent, then the value starts in column 36. */
const LABEL_COL_WIDTH = 35;

/** Lines the selected row's detail block always occupies, warning slot included. */
const DETAIL_LINES = 5;

/** The group a setting belongs to; the tab bar and the page headings share it. */
export type SettingGroupId = "process" | "notify" | "shell" | "shortcuts" | "wakebus" | "panel";

/** How Enter behaves on a row: cycle a closed set, or open the inline editor. */
export type SettingControl = "toggle" | "enum" | "number" | "text" | "shortcut";

/** One row of the settings page, and the only place its wording lives. */
export interface SettingSpec {
  readonly key: SettingKey;
  readonly label: string;
  readonly summary: string;
  readonly control: SettingControl;
  /** Allowed values for a `toggle` or `enum`, in cycle order. */
  readonly values?: readonly string[];
  readonly group: SettingGroupId;
  /** A key one platform reads; `undefined` means both. */
  readonly platform?: "win32" | "posix";
}

/**
 * The page's single source of truth (ADR-0047). Order is the row order: the
 * group's position in `GROUP_ORDER` is the tab order, and a group's keys are
 * listed here in the order the cursor walks them.
 */
export const SETTING_SPECS: readonly SettingSpec[] = [
  {
    key: "outputCapBytes",
    label: "Output cap",
    summary: "Maximum bytes kept in a process task's output file before it is stopped.",
    control: "number",
    group: "process",
  },
  {
    key: "maxRunningTasks",
    label: "Max running tasks",
    summary: "Maximum concurrent running process tasks in one session (children included).",
    control: "number",
    group: "process",
  },
  {
    key: "adoptForeground",
    label: "Adopt foreground commands",
    summary: "Whether built-in bash/powershell tools and ! commands are adopted (on | off).",
    control: "toggle",
    values: ["on", "off"],
    group: "process",
  },
  {
    key: "foregroundTimeoutSeconds",
    label: "Foreground detach timeout",
    summary:
      "Whole seconds a foreground command waits before detaching to a background task (0 = off).",
    control: "number",
    group: "process",
  },
  {
    key: "notify",
    label: "Terminal notification",
    summary: "Whether an ending task emits an OSC 9 terminal notification (on | off).",
    control: "toggle",
    values: ["on", "off"],
    group: "notify",
  },
  {
    key: "retentionDays",
    label: "Retention",
    summary: "Whole days a finished session's records and outputs are kept before pruning.",
    control: "number",
    group: "notify",
  },
  {
    key: "shell",
    label: "Shell",
    summary: "Default Windows shell for process tasks (bash | cmd).",
    control: "enum",
    values: WINDOWS_SHELLS,
    group: "shell",
    platform: "win32",
  },
  {
    key: "shellPath",
    label: "Shell path",
    summary: "Explicit Windows executable path for the configured shell (paired with shell).",
    control: "text",
    group: "shell",
    platform: "win32",
  },
  {
    key: "posixShell",
    label: "POSIX shell",
    summary: "Default POSIX shell for process tasks (bash | sh | inherit).",
    control: "enum",
    values: POSIX_SHELLS,
    group: "shell",
    platform: "posix",
  },
  {
    key: "posixShellPath",
    label: "POSIX shell path",
    summary:
      "Explicit POSIX executable path for the configured posixShell (paired with posixShell).",
    control: "text",
    group: "shell",
    platform: "posix",
  },
  {
    key: "shortcuts.tasks",
    label: "Panel shortcut",
    summary: "Key that opens this panel: a pi KeyId such as shift+down (needs /reload).",
    control: "shortcut",
    group: "shortcuts",
  },
  {
    key: "shortcuts.release",
    label: "Release shortcut",
    summary: "Key that lets one waiting command go: a pi KeyId such as ctrl+shift+b (/reload).",
    control: "shortcut",
    group: "shortcuts",
  },
  {
    key: "wakeBus.enabled",
    label: "Shared wake bus",
    summary:
      "Use one machine-wide wake source watch shared across sessions (true | false; needs /reload).",
    control: "toggle",
    values: ["false", "true"],
    group: "wakebus",
  },
  {
    key: "panelHeight",
    label: "Panel height",
    summary: "Fixed rows the list and settings pages draw (10-60); a shorter pane wins.",
    control: "number",
    group: "panel",
  },
  {
    key: "panelPosition",
    label: "Panel position",
    summary: "Where the panel opens: editor-slot (inline) or overlay; changing moves it.",
    control: "enum",
    values: PANEL_POSITIONS,
    group: "panel",
  },
];

const GROUP_ORDER: readonly SettingGroupId[] = [
  "process",
  "notify",
  "shell",
  "shortcuts",
  "wakebus",
  "panel",
];

const GROUP_TITLES: Readonly<Record<SettingGroupId, string>> = {
  process: "PROCESS",
  notify: "NOTIFICATIONS & RETENTION",
  shell: "SHELL",
  shortcuts: "SHORTCUTS",
  wakebus: "WAKE BUS",
  panel: "PANEL",
};

/** Short labels for the tab bar; the page headings keep the long form. */
const GROUP_TAB_LABELS: Readonly<Record<SettingGroupId, string>> = {
  process: "Process",
  notify: "Notifications",
  shell: "Shell",
  shortcuts: "Shortcuts",
  wakebus: "Wake bus",
  panel: "Panel",
};

const SPEC_BY_KEY = new Map<SettingKey, SettingSpec>(SETTING_SPECS.map((spec) => [spec.key, spec]));

/** The spec behind a key; every legal key has one. */
export function settingSpec(key: SettingKey): SettingSpec {
  const spec = SPEC_BY_KEY.get(key);
  if (spec === undefined) throw new Error(`no setting spec for ${key}`);
  return spec;
}

/** The specs this platform shows, in page order. */
export function settingSpecsForPlatform(platform: NodeJS.Platform): readonly SettingSpec[] {
  return SETTING_SPECS.filter(
    (spec) =>
      spec.platform === undefined ||
      (spec.platform === "win32" ? platform === "win32" : platform !== "win32"),
  );
}

/** One group of the settings page: a heading, a tab label and the keys under it. */
export interface SettingGroup {
  readonly id: SettingGroupId;
  readonly title: string;
  readonly tab: string;
  readonly keys: readonly SettingKey[];
}

/**
 * The settings page as groups. This list is also the cursor order inside the
 * `ALL` tab, because `settingKeysForPlatform` is it flattened — a group heading
 * is drawn, never landed on.
 */
export function settingGroups(platform: NodeJS.Platform): readonly SettingGroup[] {
  const specs = settingSpecsForPlatform(platform);
  return GROUP_ORDER.map((id) => ({
    id,
    title: GROUP_TITLES[id],
    tab: GROUP_TAB_LABELS[id],
    keys: specs.filter((spec) => spec.group === id).map((spec) => spec.key),
  })).filter((group) => group.keys.length > 0);
}

/** Setting keys applicable to the given platform (hiding the other platform's shell pair). */
export function settingKeysForPlatform(platform: NodeJS.Platform): readonly SettingKey[] {
  return settingGroups(platform).flatMap((group) => group.keys);
}

/** Keys visible on the settings page for the given snapshot's platform. */
export function visibleSettingKeys(settings: Settings): readonly SettingKey[] {
  return settingKeysForPlatform(settings.platform);
}

/** The tab bar: `ALL`, one tab per group, and `TEMPLATES` when the view can write them. */
export interface SettingsTabSpec {
  readonly id: SettingsTab;
  readonly label: string;
}

export function settingsTabs(
  platform: NodeJS.Platform,
  hasTemplates: boolean,
): readonly SettingsTabSpec[] {
  return [
    { id: "all", label: "All" },
    ...settingGroups(platform).map((group) => ({ id: group.id, label: group.tab })),
    ...(hasTemplates ? [{ id: "templates" as const, label: "Templates" }] : []),
  ];
}

/** Everything a search query matches on one row. */
function searchText(spec: SettingSpec, settings: Settings): string {
  return [
    spec.key,
    spec.label,
    spec.summary,
    spec.control,
    ...(spec.values ?? []),
    formatSettingValue(spec.key, layerValue(settings.effective, spec.key), settings.platform),
  ]
    .join("\n")
    .toLowerCase();
}

/** The settings rows a tab shows, in cursor order, after the search filter. */
export function settingKeysForTab(
  settings: Settings,
  tab: SettingsTab,
  query: string,
): readonly SettingKey[] {
  if (tab === "templates") return [];
  const queryText = query.trim().toLowerCase();
  return settingSpecsForPlatform(settings.platform)
    .filter((spec) => tab === "all" || spec.group === tab)
    .filter((spec) => queryText === "" || searchText(spec, settings).includes(queryText))
    .map((spec) => spec.key);
}

/** Whether pressing Enter on `key` cycles a closed set of values instead of opening text input. */
export function isCycleSettingKey(key: SettingKey): boolean {
  const control = settingSpec(key).control;
  return control === "toggle" || control === "enum";
}

/** Compute the patch that cycles an enum/toggle setting to its next allowed value. */
export function nextCycledSettingPatch(
  key: SettingKey,
  scope: SettingScope,
  settings: Settings,
): SettingsPatch {
  const spec = settingSpec(key);
  const values = spec.values ?? [];
  if (values.length === 0) return {};
  const layer = settings.layers[scope];
  const current = layerValue(layer, key) ?? layerValue(settings.effective, key);
  if (key === "wakeBus.enabled") {
    const enabled = current === true || current === "true";
    return { [key]: !enabled };
  }
  const index = Math.max(0, values.indexOf(String(current)));
  const next = values[(index + 1) % values.length] ?? values[0];
  if (next === undefined) return {};
  // Changing the shell in a file that also pinned a path for the old shell drops
  // the old path so the new shell resolves cleanly unless re-pinned.
  if (key === "shell") {
    return layer.shellPath !== undefined ? { shell: next, shellPath: undefined } : { shell: next };
  }
  if (key === "posixShell") {
    return layer.posixShellPath !== undefined
      ? { posixShell: next, posixShellPath: undefined }
      : { posixShell: next };
  }
  return { [key]: next };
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
  if (settingSpec(key).control === "number") {
    const num = Number(trimmed);
    if (
      key === "panelHeight" &&
      (!Number.isSafeInteger(num) || num < MIN_PANEL_HEIGHT_ROWS || num > MAX_PANEL_HEIGHT_ROWS)
    ) {
      throw new Error(
        `settings.panelHeight must be a whole number from ${String(MIN_PANEL_HEIGHT_ROWS)} to ${String(MAX_PANEL_HEIGHT_ROWS)} rows; received ${trimmed}`,
      );
    }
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
    ? `Reset settings.${key} to its default in ${scope} (${targetFile})`
    : `Saved settings.${key} = ${formatSettingValue(key, layerValue(settings.layers[scope], key), settings.platform)} to ${scope} (${targetFile})`;
  const shadowedBy = shadowingEnvVar(key, settings);
  const reload = isReloadRequiredSetting(key) ? " · requires /reload" : " · active immediately";
  const shadow = shadowedBy !== undefined ? ` · shadowed by ${shadowedBy} in env` : "";
  return `${action}${reload}${shadow}`;
}

/** A row's value, formatted for the page and the save notice. */
export function formatSettingValue(
  key: SettingKey,
  value: unknown,
  platform: NodeJS.Platform,
): string {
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
  if (key === "panelHeight" && typeof value === "number") {
    return `${String(value)} rows`;
  }
  // A shortcut reads as the key a person presses, the way `/hotkeys` prints it.
  if (isShortcutSettingKey(key) && typeof value === "string") return shortcutLabel(value, platform);
  return typeof value === "string" ? value : String(value);
}

/** The active tab is bright and inverted; inactive tabs are plain text on the page. */
function tabPill(theme: Theme, label: string, active: boolean): string {
  return active
    ? theme.fg("accent", theme.inverse(theme.bold(` ${label} `)))
    : theme.fg("muted", ` ${label} `);
}

/** Draw the tab bar, expanding around the active tab so narrow terminals keep it visible. */
function renderSettingsTabs(
  tabs: readonly SettingsTabSpec[],
  active: SettingsTab,
  width: number,
  theme: Theme,
): string {
  if (tabs.length === 0) return " ".repeat(width);
  const labels = tabs.map((tab) => ` ${tab.label} `);
  const widths = labels.map((label) => visibleWidth(label));
  const activeIndex = Math.max(
    0,
    tabs.findIndex((tab) => tab.id === active),
  );
  const total = (start: number, end: number): number => {
    let sum = 0;
    for (let i = start; i < end; i += 1) sum += widths[i] ?? 0;
    sum += Math.max(0, end - start - 1);
    sum += start > 0 ? 2 : 0;
    sum += end < tabs.length ? 2 : 0;
    return sum;
  };
  let start = activeIndex;
  let end = activeIndex + 1;
  let preferRight = true;
  while (start > 0 || end < tabs.length) {
    let progressed = false;
    const tryRight = (): boolean => {
      if (end < tabs.length && total(start, end + 1) <= width) {
        end += 1;
        return true;
      }
      return false;
    };
    const tryLeft = (): boolean => {
      if (start > 0 && total(start - 1, end) <= width) {
        start -= 1;
        return true;
      }
      return false;
    };
    if (preferRight) {
      if (tryRight()) progressed = true;
      if (tryLeft()) progressed = true;
    } else {
      if (tryLeft()) progressed = true;
      if (tryRight()) progressed = true;
    }
    if (!progressed) break;
    preferRight = !preferRight;
  }
  const cells = tabs.slice(start, end).map((tab) => tabPill(theme, tab.label, tab.id === active));
  if (start > 0) cells.unshift(theme.fg("muted", "‹"));
  if (end < tabs.length) cells.push(theme.fg("muted", "›"));
  return pad(cells.join(" "), width);
}

/**
 * One row, in the reference panel's shape: a one-cell indent, the name padded to a
 * fixed column, then the effective value. The value's colour says where it came from —
 * a user-set layer is `success`, a default is `muted`, the selected row is `text`, an
 * open editor is `accent` (ADR-0047); the description under the selected row names its
 * layer and whether the change waits for `/reload`.
 */
function renderSettingRow(
  panel: PanelView,
  key: SettingKey,
  selected: boolean,
  width: number,
): string {
  const theme = panel.theme;
  const settings = panel.currentSettings();
  const spec = settingSpec(key);
  const editing = selected && panel.settingsEditing;
  const valueText = editing
    ? panel.settingsDraft === "" && panel.settingsCapturing
      ? "[press a key…]"
      : isShortcutSettingKey(key) && panel.settingsDraft !== ""
        ? shortcutLabel(panel.settingsDraft, settings.platform)
        : panel.settingsDraft
    : formatSettingValue(key, layerValue(settings.effective, key), settings.platform);
  const tone = editing
    ? "accent"
    : selected
      ? "text"
      : settings.sources[key] === "default"
        ? "muted"
        : "success";
  const row = ` ${pad(spec.label, LABEL_COL_WIDTH)}${theme.fg(tone, valueText)}`;
  return selected ? theme.bg("selectedBg", pad(row, width)) : row;
}

/** One template row inside the TEMPLATES tab, shaped like a setting row. */
function renderTemplateRow(
  panel: PanelView,
  name: string,
  selected: boolean,
  width: number,
): string {
  const theme = panel.theme;
  const template = panel.currentTemplates().templates.get(name);
  const command = template?.command.replace(/\s+/gu, " ") ?? "";
  const value = truncateToWidth(command, Math.max(1, width - 1 - LABEL_COL_WIDTH), "…", false);
  const row = ` ${pad(name, LABEL_COL_WIDTH)}${theme.fg(selected ? "text" : "muted", value)}`;
  return selected ? theme.bg("selectedBg", pad(row, width)) : row;
}

/**
 * The selected row's description, drawn directly under it the way the reference
 * panel does: four-space indent, muted summary, dim provenance, and a warning when
 * an environment variable shadows the file value (ADR-0047).
 */
function renderSettingDetail(panel: PanelView, key: SettingKey, width: number): string[] {
  const theme = panel.theme;
  const settings = panel.currentSettings();
  const scope = panel.settingsScope;
  const spec = settingSpec(key);
  // A key with no environment variable says so: the two shortcuts are JSON only,
  // because the ten `PI_PRETTY_TASK_*` variables are frozen (ADR-0037).
  const envName = SETTING_ENV_BY_KEY[key];
  const applyLine = isReloadRequiredSetting(key) ? "applies after /reload" : "applies immediately";
  const summary = truncateToWidth(
    `${spec.label} — ${spec.summary}`,
    Math.max(1, width - 4),
    "…",
    false,
  );
  const lines = [`    ${theme.fg("muted", summary)}`];
  const origin = `from ${settings.sources[key]}${envName === undefined ? "" : ` (${envName})`} · ${applyLine}`;
  lines.push(`    ${theme.fg("muted", origin)}`);
  const shadowedBy = shadowingEnvVar(key, settings);
  if (shadowedBy !== undefined) {
    lines.push(
      `    ${theme.fg("warning", `⚠ ${shadowedBy} is set in process.env: ${scope} edits save but stay inactive.`)}`,
    );
  }
  lines.push(
    `    ${theme.fg("muted", `env=${formatLayerEntry(key, settings.layers.env)} · project=${formatLayerEntry(key, settings.layers.project)} · agent=${formatLayerEntry(key, settings.layers.agent)} · default=${formatLayerEntry(key, settings.layers.default)}`)}`,
  );
  // The block keeps one height whatever the selected key says: a warning, a
  // longer summary or a missing shadow line must not resize the panel under the
  // cursor. Five lines hold the widest case (two summary lines, origin, layers,
  // warning) and leave the rest blank.
  while (lines.length < DETAIL_LINES) lines.push("");
  return lines;
}

/** Render the `mode = "settings"` page inside the panel frame. */
export function renderSettingsView(panel: PanelView, width: number): string[] {
  const theme = panel.theme;
  const settings = panel.currentSettings();
  const scope = panel.settingsScope;
  const targetFile =
    scope === "project" ? settings.templatePaths.projectFile : settings.templatePaths.agentFile;
  const inner = Math.max(1, width - 2);
  const capacity = Math.max(1, panel.renderHeight - FRAME_ROWS);

  const title = `SETTINGS · target: ${scope} (${targetFile})`;
  const subtitle =
    "precedence: env > project (.pi/pretty-task.json) > agent (pretty-task.json) > default";

  const body: string[] = [];
  // A key this version does not read is skipped, not fatal (ADR-0029, 修订 2026-12-07):
  // the page is where the person who owns the file finds out, so the line sits above the
  // tab bar where a settings edit is about to happen. Compact mode keeps one warning line;
  // the rest are counted so the fixed-height frame never grows.
  if (settings.warnings.length > 0) {
    const first = settings.warnings[0] ?? "";
    const extra =
      settings.warnings.length > 1 ? ` (+${String(settings.warnings.length - 1)} more)` : "";
    body.push(
      ` ${theme.fg("warning", truncateToWidth(`⚠ ${first}${extra}`, Math.max(1, inner - 1), "…", false))}`,
    );
  }

  const hasTemplates = panel.source.updateTemplates !== undefined;
  const tabs = settingsTabs(settings.platform, hasTemplates);
  const activeTab = tabs.some((tab) => tab.id === panel.settingsTab) ? panel.settingsTab : "all";
  body.push(renderSettingsTabs(tabs, activeTab, inner, theme));
  // The search field is a full-width band, the way the reference panel draws it: the
  // line itself is its own state, not one more row inside the list. The fixed frame
  // spends its rows on the rows the reader can act on, not on blank separators.
  const searchLine = theme.bg(
    "toolPendingBg",
    pad(` > ${panel.settingsQuery}${theme.inverse(" ")}`, inner),
  );
  body.push(searchLine);

  const reservedNotice = panel.notice === undefined ? 0 : 1;
  const contentRoom = Math.max(0, capacity - body.length - reservedNotice);
  const keys = settingKeysForTab(settings, activeTab, panel.settingsQuery);
  const templates = activeTab === "templates" ? [...panel.currentTemplates().templates.keys()] : [];
  const rowCount = activeTab === "templates" ? templates.length : keys.length;
  const selectedIndex = Math.min(Math.max(0, rowCount - 1), Math.max(0, panel.settingsIndex));

  const windowStart = (visible: number): number =>
    Math.max(0, Math.min(selectedIndex - Math.floor(visible / 2), rowCount - visible));

  if (contentRoom > 0) {
    if (activeTab === "templates") {
      if (templates.length === 0) {
        body.push(
          theme.fg("muted", "No templates saved yet — press S on a process detail to save one."),
        );
      } else {
        const visible = Math.min(templates.length, contentRoom);
        const start = windowStart(visible);
        for (let index = start; index < start + visible; index += 1) {
          const name = templates[index];
          if (name !== undefined) {
            body.push(renderTemplateRow(panel, name, index === selectedIndex, inner));
          }
        }
      }
    } else if (keys.length === 0) {
      body.push(theme.fg("muted", "No matching settings."));
    } else {
      const detailCount = panel.settingsEditing ? 0 : Math.min(3, Math.max(0, contentRoom - 1));
      const visibleKeys = Math.max(1, Math.min(keys.length, contentRoom - detailCount));
      const start = windowStart(visibleKeys);
      for (let index = start; index < start + visibleKeys; index += 1) {
        const key = keys[index];
        if (key === undefined) continue;
        body.push(renderSettingRow(panel, key, index === selectedIndex, inner));
        // The description belongs to the selected row and sits right under it, as in
        // the reference panel — not in a block after the whole list.
        if (index === selectedIndex && !panel.settingsEditing) {
          body.push(...renderSettingDetail(panel, key, inner).slice(0, detailCount));
        }
      }
    }
  }

  if (panel.notice !== undefined) {
    body.push(` ${theme.fg("warning", panel.notice)}`);
  }
  while (body.length < capacity) body.push("");

  const footerKeys = panel.settingsEditing
    ? SETTINGS_EDIT_KEYS
    : panel.settingsCapturing
      ? SETTINGS_CAPTURE_KEYS
      : activeTab === "templates"
        ? SETTINGS_TEMPLATE_KEYS
        : SETTINGS_KEYS;
  const footer = fittedFooter(footerKeys, Math.max(1, inner - 2));
  return panel.frame(title, subtitle, body.slice(0, capacity), footer, width);
}

function formatLayerEntry(key: SettingKey, layer: SettingsFileLayer): string {
  const value = layerValue(layer, key);
  return value === undefined ? "—" : JSON.stringify(value);
}
