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
  readSettings,
  type SettingKey,
  type SettingsPatch,
} from "../../config/settings.js";
import { parseShortcutKey, shortcutLabel } from "../../tasks/base/shortcut.js";
import type { TemplatePatch } from "../../tasks/process/templates.js";
import { messageOf } from "./format.js";
import {
  formatSettingSavedNotice,
  initialDraftForSetting,
  isCycleSettingKey,
  nextCycledSettingPatch,
  parseDraftSettingPatch,
  visibleSettingKeys,
} from "./settings-view.js";
import type { PanelHost } from "./view.js";

/** `s` on the list: open the four-layer settings view (ADR-0029). */
export function openSettings(panel: PanelHost): void {
  panel.cachedSettings = panel.source.settings?.() ?? readSettings({ env: {} });
  panel.cachedTemplates = panel.source.templates?.();
  panel.templateIndex = 0;
  panel.mode = "settings";
  panel.settingsEditing = false;
  panel.settingsCapturing = false;
  panel.settingsDraft = "";
  panel.notice = undefined;
  panel.paint();
}

/** `←` or `Esc` from the settings view: return to the task list. */
export function closeSettings(panel: PanelHost): void {
  panel.settingsEditing = false;
  panel.settingsCapturing = false;
  panel.settingsDraft = "";
  panel.mode = "list";
  panel.notice = undefined;
  panel.paint();
}

/** `t` or `Tab` in the settings view: switch the target file between project and agent. */
export function toggleSettingsScope(panel: PanelHost): void {
  panel.settingsScope = panel.settingsScope === "project" ? "agent" : "project";
  panel.settingsEditing = false;
  panel.settingsCapturing = false;
  panel.settingsDraft = "";
  panel.notice = undefined;
  panel.paint();
}

/** `↑` / `↓` in the settings view: settings first, then the template list (ADR-0029). */
export function moveSettingsCursor(panel: PanelHost, delta: number): void {
  const keys = visibleSettingKeys(panel.currentSettings());
  // Read-only sources show no template list, and neither does a file without templates.
  if (panel.source.updateTemplates === undefined || panel.currentTemplates().templates.size === 0) {
    if (keys.length === 0) return;
    panel.settingsIndex = Math.min(keys.length - 1, Math.max(0, panel.settingsIndex + delta));
  } else {
    // Keys.length is the template-list row: a clamp, not a wrap, so the list is never skipped.
    panel.settingsIndex = Math.min(keys.length, Math.max(0, panel.settingsIndex + delta));
  }
  if (panel.onTemplateList()) panel.templateIndex = 0;
  panel.paint();
}

/** `Enter` in the settings view: cycle an enum/toggle key or open inline text edit. */
export function activateSelectedSetting(panel: PanelHost): void {
  const settings = panel.currentSettings();
  const keys = visibleSettingKeys(settings);
  const key = keys[panel.settingsIndex];
  if (key === undefined) return;
  if (isCycleSettingKey(key)) {
    const patch = nextCycledSettingPatch(key, panel.settingsScope, settings);
    applySettingPatch(panel, key, patch, false);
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
  const key = visibleSettingKeys(settings)[panel.settingsIndex];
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

/** `Esc` or `alt+q` while editing a setting value: discard the draft and stay in settings. */
export function cancelSettingEdit(panel: PanelHost): void {
  panel.settingsEditing = false;
  panel.settingsCapturing = false;
  panel.settingsDraft = "";
  panel.paint();
}

/** `Enter` while editing a setting value: validate and write the draft to the active target file. */
export function commitSettingEdit(panel: PanelHost): void {
  const settings = panel.currentSettings();
  const keys = visibleSettingKeys(settings);
  const key = keys[panel.settingsIndex];
  if (key === undefined) return;
  if (panel.settingsCapturing && panel.settingsDraft.trim() === "") {
    // Enter with nothing recorded saves nothing: the row keeps the value it had.
    cancelSettingEdit(panel);
    return;
  }
  const cleared = panel.settingsDraft.trim() === "";
  const patch = parseDraftSettingPatch(key, panel.settingsDraft, panel.settingsScope, settings);
  panel.settingsEditing = false;
  panel.settingsCapturing = false;
  panel.settingsDraft = "";
  applySettingPatch(panel, key, patch, cleared);
}

/** `d` in the settings view: remove the selected setting from the active target file. */
export function clearSelectedSettingFromFile(panel: PanelHost): void {
  const settings = panel.currentSettings();
  const keys = visibleSettingKeys(settings);
  const key = keys[panel.settingsIndex];
  if (key === undefined) return;
  applySettingPatch(panel, key, { [key]: undefined }, true);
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
  panel.enqueue(async () => {
    try {
      panel.cachedSettings = await update(scope, patch);
      panel.notice = formatSettingSavedNotice(key, scope, cleared, panel.cachedSettings);
    } catch (error) {
      panel.notice = messageOf(error);
    }
    panel.paint();
  });
}

/** The cursor sits on the template list when it has walked past every setting row. */
export function onTemplateList(panel: PanelHost): boolean {
  return panel.settingsIndex >= visibleSettingKeys(panel.currentSettings()).length;
}

export function moveTemplateCursor(panel: PanelHost, delta: number): void {
  const names = [...panel.currentTemplates().templates.keys()];
  panel.templateIndex = Math.min(names.length - 1, Math.max(0, panel.templateIndex + delta));
}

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
  const name = [...panel.currentTemplates().templates.keys()][panel.templateIndex];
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
