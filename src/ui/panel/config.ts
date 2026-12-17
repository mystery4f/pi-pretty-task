/**
 * The settings page's intents (ADR-0029): walk the four-layer settings and the
 * template list, cycle or edit one key, save a detail as a template. Every
 * write goes through the panel's source, so a read-only view stays read-only and
 * a failed write turns into a notice instead of a thrown error.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { isKittyProtocolActive, type KeyId, parseKey } from "@earendil-works/pi-tui";
import {
  isShortcutSettingKey,
  layerValue,
  readSettings,
  type SettingKey,
  type SettingsPatch,
} from "../../config/settings.js";
import { parseShortcutKey, shortcutLabel } from "../../tasks/base/shortcut.js";
import type { TemplatePatch } from "../../tasks/process/templates.js";
import { messageOf } from "./format.js";
import { QUERY_MAX_LENGTH } from "./model.js";
import {
  formatSettingSavedNotice,
  initialDraftForSetting,
  isCycleSettingKey,
  nextCycledSettingPatch,
  parseDraftSettingPatch,
  settingKeysForTab,
  settingsTabs,
} from "./settings-view.js";
import type { PanelHost } from "./view.js";

/** `s` on the list: open the settings page (ADR-0029), fresh at the ALL tab with no query. */
export function openSettings(panel: PanelHost): void {
  panel.cachedSettings = panel.source.settings?.() ?? readSettings({ env: {} });
  panel.cachedTemplates = panel.source.templates?.();
  panel.settingsTab = "all";
  panel.settingsQuery = "";
  panel.settingsIndex = 0;
  panel.mode = "settings";
  resetSettingEdit(panel);
  panel.notice = undefined;
  panel.paint();
}

/** `←` or `Esc` from the settings page: return to the task list. */
export function closeSettings(panel: PanelHost): void {
  resetSettingEdit(panel);
  panel.settingsQuery = "";
  panel.mode = "list";
  panel.notice = undefined;
  panel.paint();
}

/** `ctrl+t` on the settings page: switch the target file between project and agent. */
export function toggleSettingsScope(panel: PanelHost): void {
  panel.settingsScope = panel.settingsScope === "project" ? "agent" : "project";
  resetSettingEdit(panel);
  panel.notice = undefined;
  panel.paint();
}

/**
 * `Tab` / `Shift+Tab` on the settings page: move to the next or previous tab
 * (ADR-0047). A tab switch restarts the cursor, because the rows belong to the
 * tab that was open when they were listed.
 */
export function switchSettingsTab(panel: PanelHost, delta: number): void {
  const tabs = settingsTabs(
    panel.currentSettings().platform,
    panel.source.updateTemplates !== undefined,
  );
  if (tabs.length === 0) return;
  const current = tabs.findIndex((tab) => tab.id === panel.settingsTab);
  const base = Math.max(current, 0);
  const next = tabs[(((base + delta) % tabs.length) + tabs.length) % tabs.length];
  if (next === undefined) return;
  panel.settingsTab = next.id;
  panel.settingsIndex = 0;
  resetSettingEdit(panel);
  panel.notice = undefined;
  panel.paint();
}

/**
 * Any printable character on the settings page: it is search text, never a command
 * (ADR-0047). The cursor restarts so the first visible row is the selected one.
 */
export function enterSettingsQuery(panel: PanelHost, text: string): void {
  panel.settingsQuery = text.slice(0, QUERY_MAX_LENGTH);
  panel.settingsIndex = 0;
  resetSettingEdit(panel);
  panel.paint();
}

/** The rows the open tab shows after the search filter: the one list the cursor walks. */
function visibleKeys(panel: PanelHost): readonly SettingKey[] {
  return settingKeysForTab(panel.currentSettings(), panel.settingsTab, panel.settingsQuery);
}

function templateNames(panel: PanelHost): readonly string[] {
  return [...panel.currentTemplates().templates.keys()];
}

/** Rows the open tab offers: the filtered settings, or the template names. */
function rowCount(panel: PanelHost): number {
  return panel.settingsTab === "templates"
    ? templateNames(panel).length
    : visibleKeys(panel).length;
}

/** `↑` / `↓` on the settings page: walk the open tab's rows, clamped at both ends. */
export function moveSettingsCursor(panel: PanelHost, delta: number): void {
  const count = rowCount(panel);
  if (count === 0) return;
  panel.settingsIndex = Math.min(count - 1, Math.max(0, panel.settingsIndex + delta));
  panel.paint();
}

/** `Enter` on the settings page: cycle an enum/toggle row, or open its inline editor. */
export function activateSelectedSetting(panel: PanelHost): void {
  if (panel.settingsTab === "templates") {
    // A template has nothing to edit; `alt+r` removes it.
    panel.notify("alt+r removes the selected template.");
    return;
  }
  const settings = panel.currentSettings();
  const key = visibleKeys(panel)[panel.settingsIndex];
  if (key === undefined) return;
  if (isCycleSettingKey(key)) {
    applySettingPatch(
      panel,
      key,
      nextCycledSettingPatch(key, panel.settingsScope, settings),
      false,
    );
    return;
  }
  panel.settingsEditing = true;
  // A shortcut row records the next press instead of reading typed text (ADR-0039).
  panel.settingsCapturing = isShortcutSettingKey(key);
  panel.settingsDraft = panel.settingsCapturing
    ? ""
    : initialDraftForSetting(key, panel.settingsScope, settings);
  panel.notice = undefined;
  panel.paint();
}

/**
 * Record one keypress into the open shortcut row (ADR-0039).
 *
 * The sequence is handed to pi's own `parseKey`, so nothing here pattern-matches a
 * terminal escape. Three presses are refused with the row still open: a sequence pi
 * cannot read, a key that resolves to the other shortcut's press (one press cannot do
 * both, ADR-0037), and a value the KeyId grammar rejects. A terminal that never
 * negotiated the Kitty keyboard protocol reports `alt+shift+b` as `alt+b`, so the
 * notice says so instead of letting a wrong key look right.
 */
export function captureShortcutKey(panel: PanelHost, data: string): void {
  const settings = panel.currentSettings();
  const key = visibleKeys(panel)[panel.settingsIndex];
  if (key === undefined || !isShortcutSettingKey(key)) return;
  const pressed = parseKey(data);
  if (pressed === undefined) {
    panel.notice = "this sequence is not a key pi can read; press a key, or Esc to cancel";
    panel.paint();
    return;
  }
  let keyId: KeyId;
  try {
    keyId = parseShortcutKey(pressed, `settings.${key}`);
  } catch (error) {
    panel.notice = messageOf(error);
    panel.paint();
    return;
  }
  const other =
    key === "shortcuts.tasks" ? settings.shortcuts.release.keyId : settings.shortcuts.tasks.keyId;
  if (keyId === other) {
    panel.notice = `${shortcutLabel(keyId, settings.platform)} is the other shortcut's key; one press cannot do both`;
    panel.paint();
    return;
  }
  panel.settingsDraft = keyId;
  panel.notice = isKittyProtocolActive()
    ? undefined
    : "this terminal does not report every modifier (no Kitty keyboard protocol); check /hotkeys after /reload";
  panel.paint();
}

/** Update the inline text draft while editing a numeric or path setting. */
export function enterSettingsDraft(panel: PanelHost, draft: string): void {
  panel.settingsDraft = draft.slice(0, 256);
  panel.paint();
}

/** `Esc` or `alt+q` while editing a setting value: discard the draft and stay on the page. */
export function cancelSettingEdit(panel: PanelHost): void {
  resetSettingEdit(panel);
  panel.paint();
}

/** `Enter` while editing a setting value: validate the draft and write it to the target file. */
export function commitSettingEdit(panel: PanelHost): void {
  const settings = panel.currentSettings();
  const key = visibleKeys(panel)[panel.settingsIndex];
  if (key === undefined) return;
  if (panel.settingsCapturing && panel.settingsDraft.trim() === "") {
    // Enter with nothing recorded saves nothing: the row keeps the value it had.
    cancelSettingEdit(panel);
    return;
  }
  const cleared = panel.settingsDraft.trim() === "";
  let patch: SettingsPatch;
  try {
    patch = parseDraftSettingPatch(key, panel.settingsDraft, panel.settingsScope, settings);
  } catch (error) {
    panel.notice = messageOf(error);
    panel.paint();
    return;
  }
  resetSettingEdit(panel);
  applySettingPatch(panel, key, patch, cleared);
}

/**
 * `alt+r` on the settings page: put the selected row back on its default by deleting
 * the key from the target file, so it falls through to the next layer or to the
 * built-in default (ADR-0047). It works while a value is being edited too — the draft
 * is dropped, because the reader asked for the default instead of a value.
 */
export function resetSelectedSetting(panel: PanelHost): void {
  if (panel.settingsTab === "templates") {
    // The template tab has no defaults; its `alt+r` removes the template.
    clearSelectedTemplateFromFile(panel);
    return;
  }
  if (panel.settingsEditing) resetSettingEdit(panel);
  const key = visibleKeys(panel)[panel.settingsIndex];
  if (key === undefined) return;
  const scope = panel.settingsScope;
  if (layerValue(panel.currentSettings().layers[scope], key) === undefined) {
    panel.notice = `${key} is already using its default in the ${scope} file.`;
    panel.paint();
    return;
  }
  applySettingPatch(panel, key, { [key]: undefined }, true);
}

function resetSettingEdit(panel: PanelHost): void {
  panel.settingsEditing = false;
  panel.settingsCapturing = false;
  panel.settingsDraft = "";
}

function applySettingPatch(
  panel: PanelHost,
  key: SettingKey,
  patch: SettingsPatch,
  cleared: boolean,
): void {
  const update = panel.source.updateSettings;
  if (update === undefined) {
    panel.notify("Settings are read-only in this view.");
    return;
  }
  const scope = panel.settingsScope;
  const positionBefore = panel.currentSettings().panelPosition;
  panel.enqueue(async () => {
    try {
      panel.cachedSettings = await update(scope, patch);
      if (panel.cachedSettings.panelPosition !== positionBefore) {
        panel.requestReopen();
        return;
      }
      panel.notice = formatSettingSavedNotice(key, scope, cleared, panel.cachedSettings);
    } catch (error) {
      panel.notice = messageOf(error);
    }
    panel.paint();
  });
}
/** `s` on the process detail saves a template, which the TEMPLATES tab then lists. */
export function saveDetailAsTemplate(panel: PanelHost): void {
  const task = panel.detailRow()?.task;
  if (task === undefined) return;
  if (panel.source.updateTemplates === undefined) {
    panel.notify("Templates are read-only in this view.");
    return;
  }
  if (task.kind !== "process" && task.kind !== "cmd-loop") {
    panel.notify("Only a process or command loop has a command to save.");
    return;
  }
  applyTemplatePatch(
    panel,
    { name: task.id, template: { command: task.command } },
    `saved "${task.id}"`,
  );
}

/** Removes the template under the cursor from the file the settings page is showing. */
export function clearSelectedTemplateFromFile(panel: PanelHost): void {
  const name = templateNames(panel)[panel.settingsIndex];
  if (name === undefined) return;
  applyTemplatePatch(panel, { name }, `removed "${name}"`);
}

function applyTemplatePatch(panel: PanelHost, patch: TemplatePatch, done: string): void {
  const update = panel.source.updateTemplates;
  if (update === undefined) {
    panel.notify("Templates are read-only in this view.");
    return;
  }
  const scope = panel.settingsScope;
  panel.enqueue(async () => {
    try {
      panel.cachedTemplates = await update(scope, patch);
      panel.notice = `Template ${done} in ${scope} file; the next call picks it up.`;
    } catch (error) {
      panel.notice = messageOf(error);
    }
    panel.paint();
  });
}
