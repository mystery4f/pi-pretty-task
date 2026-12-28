/** What a page may read of the panel.
 *
 * The panel is one object with mutable state, and a page draws from it without
 * ever changing it. Typing the renderers against this view instead of the panel
 * says so in one place: a write through it does not compile, and `list.ts` no
 * longer has to import the file that imports it back.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { Theme } from "@earendil-works/pi-coding-agent";
import type { SettingScope, Settings } from "../../config/settings.js";
import type { WakeHistoryEntry } from "../../sources/history.js";
import type { CmdLoopTask, FireRecord, PromptLoopTask } from "../../tasks/base/task.js";
import type { Iteration } from "../../tasks/loop/iteration.js";
import type { PromptPreview } from "../../tasks/loop/prompt-file.js";
import type { TemplateCatalog } from "../../tasks/process/templates.js";
import type {
  PanelFilter,
  PanelMode,
  PanelSource,
  PanelTab,
  PanelTaskView,
  PanelWakeSource,
  SettingsTab,
} from "./model.js";
import type { RowMatch } from "./query.js";

export interface PanelHost extends PanelView {
  mode: PanelMode;
  tab: PanelTab;
  filter: PanelFilter;
  showOthers: boolean;
  readonly selectedByTab: Record<PanelTab, string | undefined>;
  rows: readonly PanelTaskView[];
  otherRows: PanelTaskView[];
  selectedId: string | undefined;
  listTop: number;
  searching: boolean;
  query: string;
  readonly matchScores: Map<PanelTaskView, RowMatch>;
  detailId: string | undefined;
  detailLines: readonly string[];
  detailTruncated: boolean;
  detailError: string | undefined;
  promptPreview: PromptPreview | undefined;
  eventHistory: readonly WakeHistoryEntry[];
  sourceId: string | undefined;
  sourceHistory: readonly WakeHistoryEntry[];
  sourceTop: number;
  scrollBack: number;
  following: boolean;
  iterationFire: number | undefined;
  iterationTop: number;
  callTop: number;
  notice: string | undefined;
  settingsScope: SettingScope;
  settingsIndex: number;
  settingsEditing: boolean;
  /**
   * Whether the open edit is recording the next keypress instead of reading typed text
   * (the two shortcut rows, ADR-0039). Enter saves the recorded key, Esc drops it.
   */
  settingsCapturing: boolean;
  settingsDraft: string;
  /** Which tab of the settings page is open (ADR-0047). */
  settingsTab: SettingsTab;
  /** The settings search query: typed characters are always the query, never a command. */
  settingsQuery: string;
  cachedSettings: Settings | undefined;
  cachedTemplates: TemplateCatalog | undefined;
  readonly lastBytes: Map<string, number>;
  readonly recentGrowth: Map<string, { bytes: number; at: number }>;
  enqueue(work: () => Promise<void>): void;
  paint(): void;
  notify(text: string | undefined): void;
  remember(tab: PanelTab): void;
  refresh(): Promise<void>;
  readTail(): Promise<void>;
  readPrompt(): Promise<void>;
  readEventHistory(): Promise<void>;
  readSourceHistory(): Promise<void>;
  applyFilters(): void;
  /** Ask the opener to close and reopen this panel in the new placement (ADR-0050). */
  requestReopen(): void;
}

export interface PanelView {
  readonly theme: Theme;
  readonly now: () => number;
  readonly source: PanelSource;
  /** Width of the frame being drawn; field values are cut against it. */
  readonly renderWidth: number;
  /**
   * Rows the pane leaves the panel, as the last render measured them. A page
   * plans its body against this, so nothing is drawn past the editor slot.
   */
  readonly renderHeight: number;
  readonly tab: PanelTab;
  readonly filter: PanelFilter;
  readonly mode: PanelMode;
  readonly rows: readonly PanelTaskView[];
  readonly allRows: readonly PanelTaskView[];
  readonly otherRows: readonly PanelTaskView[];
  readonly wakeSources: readonly PanelWakeSource[];
  readonly selectedId: string | undefined;
  readonly listTop: number;
  readonly searching: boolean;
  readonly query: string;
  readonly matchScores: ReadonlyMap<PanelTaskView, RowMatch>;
  readonly detailId: string | undefined;
  readonly detailLines: readonly string[];
  readonly detailTruncated: boolean;
  readonly detailError: string | undefined;
  readonly promptPreview: PromptPreview | undefined;
  /** Source-level history read for the open event loop's Source, oldest first. */
  readonly eventHistory: readonly WakeHistoryEntry[];
  /** Source whose detail page is open, if any. */
  readonly sourceId: string | undefined;
  /** History read for the open source detail page, oldest first. */
  readonly sourceHistory: readonly WakeHistoryEntry[];
  /** First history row drawn in the source detail page, newest first. */
  readonly sourceTop: number;
  /** Lines the reader has scrolled up from the newest; 0 follows the tail. */
  readonly scrollBack: number;
  /** False while scrolled up: the buffer stays frozen so the view does not move. */
  readonly following: boolean;
  /** Which iteration of the open loop is selected, by fire number. */
  readonly iterationFire: number | undefined;
  /** First iteration row drawn in the loop detail's newest-first list. */
  readonly iterationTop: number;
  /** First call drawn in the iteration view, counted from the oldest call. */
  readonly callTop: number;
  readonly notice: string | undefined;
  readonly settingsScope: SettingScope;
  readonly settingsIndex: number;
  readonly settingsEditing: boolean;
  readonly settingsCapturing: boolean;
  readonly settingsDraft: string;
  /** The settings page's open tab, which also decides what the cursor walks (ADR-0047). */
  readonly settingsTab: SettingsTab;
  /** The settings search query; every typed character lands here. */
  readonly settingsQuery: string;
  /** The merged catalog the settings page's TEMPLATES tab lists (ADR-0029). */
  readonly currentTemplates: () => TemplateCatalog;
  currentSettings(): Settings;
  detailRow(): PanelTaskView | undefined;
  currentIteration(task: PromptLoopTask): Iteration | undefined;
  currentFire(task: CmdLoopTask): FireRecord | undefined;
  growthText(row: PanelTaskView): string;
  frame(title: string, subtitle: string, body: string[], footer: string, width: number): string[];
}
