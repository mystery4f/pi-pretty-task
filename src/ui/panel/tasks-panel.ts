/**
 * The `/pretty-task-tasks` panel: one inline dialog over every task in the session, list and detail.
 *
 * It is a plain pi-tui `Component` with no state of its own beyond keys and
 * pixels: records and processes belong to the store, and the panel reaches them
 * only through `PanelSource`. Nothing here signals a process or touches a file.
 *
 * Both kinds share one table and one key set. A loop task opens onto its
 * iterations, newest first; an iteration opens onto the tool calls that turn
 * made, in order — the panel only renders records the loop store already kept.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import type { Theme } from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";
import { readSettings, type SettingScope, type Settings } from "../../config/settings.js";
import type { WakeHistoryEntry } from "../../sources/history.js";
import type { CmdLoopTask, FireRecord, PromptLoopTask, Task } from "../../tasks/base/task.js";
import type { Iteration } from "../../tasks/loop/iteration.js";
import type { PromptPreview } from "../../tasks/loop/prompt-file.js";
import type { TemplateCatalog } from "../../tasks/process/templates.js";
import {
  activateSelectedSetting,
  cancelSettingEdit,
  captureShortcutKey,
  clearSelectedTemplateFromFile,
  closeSettings,
  commitSettingEdit,
  enterSettingsDraft,
  enterSettingsQuery,
  moveSettingsCursor,
  openSettings,
  resetSelectedSetting,
  saveDetailAsTemplate,
  switchSettingsTab,
  toggleSettingsScope,
} from "./config.js";
import { renderDetail, renderIterationDetail } from "./detail.js";
import { padPanelHeight } from "./fit-height.js";
import { frame } from "./frame.js";
import { handlePanelInput } from "./input.js";
import { PAGE_KINDS } from "./kinds.js";
import { renderList } from "./list.js";
import {
  DEFAULT_PANEL_FILTER,
  DEFAULT_RENDER_ROWS,
  fixedPanelHeight,
  type PanelFilter,
  type PanelMode,
  type PanelSource,
  type PanelTab,
  type PanelTaskView,
  type PanelTerminal,
  type PanelWakeSource,
  panelHeightBudget,
  type SettingsResumeState,
  type SettingsTab,
  type TasksPanelOptions,
} from "./model.js";
import {
  backToList,
  backToLoopPage,
  beginSearch,
  clearCallCursor,
  clearFireCursor,
  cycleFilter,
  endSearch,
  enterQuery,
  followTail,
  moveCursor,
  openIterationPage,
  openPage,
  openProcessPage,
  openSource,
  scrollCalls,
  scrollSource,
  scrollTail,
  selectPage,
  showDetailOf,
  showFire,
  switchSource,
  toggleOthers,
} from "./navigation.js";
import { mostRecentlyChangedFirst } from "./order.js";
import type { RowMatch } from "./query.js";
import { readEventHistory, readPrompt, readSourceHistory, readTail } from "./reader.js";
import { applyFilters, growthText, keepSelection, matchField, trackGrowth } from "./selection.js";
import { renderSettingsView } from "./settings-view.js";
import { renderSourceDetail } from "./source-detail.js";
import type { PanelView } from "./view.js";

export * from "./format.js";
export * from "./keys.js";
export * from "./model.js";
export * from "./query.js";
export * from "./row-filter.js";
export * from "./settings-view.js";

/** Refresh period while live rows are shown; their runtime and tail move every second. */
export const REFRESH_MS = 1000;
/** Refresh period when only settled rows are shown; their age moves slowly (ADR-0054). */
export const IDLE_REFRESH_MS = 5000;

/**
 * The page a reopened panel lands on: the last one a reader used (ADR-0012). It
 * lives outside the component because pi builds a fresh panel every time.
 */
let rememberedTab: PanelTab = "processes";

/** The page a new panel opens on. */
export function lastPanelTab(): PanelTab {
  return rememberedTab;
}

/** Put the remembered page back; a test resets it, and only a tab key changes it. */
export function rememberPanelTab(tab: PanelTab): void {
  rememberedTab = tab;
}
export class TasksPanel implements Component, PanelView {
  readonly tui: PanelTerminal;
  readonly theme: Theme;
  readonly done: () => void;
  readonly source: PanelSource;
  readonly now: () => number;
  readonly timer: ReturnType<typeof setInterval> | undefined;

  mode: PanelMode = "list";
  /** Width of the frame being drawn; field values are cut against it. */
  renderWidth = 80;
  /**
   * Rows the pane leaves the panel, measured on every render. A caller without a
   * terminal falls back to a tall default, so a test and a headless view keep
   * every field instead of drawing into a pane that may not exist.
   */
  renderHeight = DEFAULT_RENDER_ROWS;
  /** What the reader may open: the filter has already been applied. */
  rows: readonly PanelTaskView[] = [];
  /** Every row of the session, so the counts never depend on the filters. */
  allRows: readonly PanelTaskView[] = [];
  /** The page being read; a reopened panel starts on the remembered one (ADR-0012). */
  tab: PanelTab = rememberedTab;
  /** The status filter `f` cycles, applied inside the open page. */
  filter: PanelFilter = DEFAULT_PANEL_FILTER;
  /**
   * Whether `o` has brought in the other sessions working in this checkout. Their
   * rows are read-only and tagged, and the counts above never include them.
   */
  showOthers = false;
  /** Roots of the other sessions, loaded on demand and merged into the page. */
  otherRows: PanelTaskView[] = [];
  /** Wake source discovery and listeners for the panel's source area. */
  wakeSources: readonly PanelWakeSource[] = [];
  /**
   * What each page had selected when the reader left it, keyed by page. Reopening a
   * page lands where it was left rather than at the top (ADR-0012 keeps selection by id).
   */
  readonly selectedByTab: Record<PanelTab, string | undefined> = {
    processes: undefined,
    loops: undefined,
    chains: undefined,
  };
  selectedId: string | undefined;
  listTop = 0;
  /** `/` turns keys into a query instead of navigation; `alt+q` leaves it. */
  searching = false;
  /** The query outlives search mode: leaving keeps it, and the header keeps showing it. */
  query = "";
  /** Where each shown row's query landed; empty when there is no query. */
  readonly matchScores = new Map<PanelTaskView, RowMatch>();

  detailId: string | undefined;
  detailLines: readonly string[] = [];
  detailTruncated = false;
  detailError: string | undefined;
  /**
   * The open loop's prompt file as last read, or undefined when nothing open has
   * one. Projection, not drawing: the page renders whatever sits here (ticket #48).
   */
  promptPreview: PromptPreview | undefined;
  eventHistory: readonly WakeHistoryEntry[] = [];
  sourceId: string | undefined;
  sourceHistory: readonly WakeHistoryEntry[] = [];
  sourceTop = 0;
  /** Lines the reader has scrolled up from the newest; 0 follows the tail. */
  scrollBack = 0;
  /** False while scrolled up: the buffer stays frozen so the view does not move. */
  following = true;

  /** Which iteration of the open loop is selected, by fire number. */
  iterationFire: number | undefined;
  /** First iteration row drawn in the loop detail's newest-first list. */
  iterationTop = 0;
  /** First call drawn in the iteration view, counted from the oldest call. */
  callTop = 0;

  notice: string | undefined;
  settingsScope: SettingScope = "project";
  settingsIndex = 0;
  settingsEditing = false;
  settingsCapturing = false;
  settingsDraft = "";
  /** The settings page's open tab (ADR-0047): ALL, one group, or TEMPLATES. */
  settingsTab: SettingsTab = "all";
  /** The settings search query; typed characters land here rather than acting as commands. */
  settingsQuery = "";
  cachedSettings: Settings | undefined;
  cachedTemplates: TemplateCatalog | undefined;
  /** Bytes each task had at the previous refresh, so the list can show `+4.1KB ↑`. */
  readonly lastBytes = new Map<string, number>();
  readonly recentGrowth = new Map<string, { bytes: number; at: number }>();
  /** Serialises async work so a keypress never races the refresh it started. */
  pending: Promise<void> = Promise.resolve();

  /** Reopen callback supplied by the opener; undefined when the panel stands alone (ADR-0050). */
  readonly reopen: ((state: SettingsResumeState) => void) | undefined;
  constructor(options: TasksPanelOptions) {
    this.tui = options.tui;
    this.theme = options.theme;
    this.done = options.done;
    this.source = options.source;
    this.reopen = options.reopen;
    const resume = options.resumeSettings;
    if (resume !== undefined) {
      this.mode = "settings";
      this.settingsScope = resume.settingsScope;
      this.settingsTab = resume.settingsTab;
      this.settingsQuery = resume.settingsQuery;
      this.settingsIndex = resume.settingsIndex;
    }
    this.now = options.now ?? Date.now;
    const refreshMs = options.refreshMs ?? REFRESH_MS;
    if (refreshMs > 0) {
      const idleRefreshMs = Math.max(refreshMs, IDLE_REFRESH_MS);
      let lastRefreshAt = Date.now();
      this.timer = setInterval(() => {
        const period = this.liveRefreshNeeded() ? refreshMs : idleRefreshMs;
        if (Date.now() - lastRefreshAt < period) return;
        lastRefreshAt = Date.now();
        this.enqueue(async () => {
          await this.refresh();
          this.paint();
        });
      }, refreshMs);
      // Never hold the process open just because the panel is watching it.
      this.timer.unref?.();
    }
    this.enqueue(async () => {
      await this.refresh();
      this.paint();
    });
  }

  /** Resolves once every queued action has finished; a seam for deterministic tests. */
  settle(): Promise<void> {
    return this.pending;
  }

  /** Whether a shown row still moves every tick: a running task's runtime or tail. */
  liveRefreshNeeded(): boolean {
    if (this.mode === "settings") return false;
    return this.rows.some((row) => row.task.status === "running");
  }

  /** Reload rows, and the detail tail while it is being followed. */
  async refresh(): Promise<void> {
    this.wakeSources = (await this.source.wakeSources?.().catch(() => [])) ?? [];
    try {
      this.allRows = [...(await this.source.list())].sort(mostRecentlyChangedFirst);
      // The other sessions are read only when `o` asked for them, and a failure to
      // read one of them must never empty the rows this session does own.
      this.otherRows =
        this.showOthers && this.source.others !== undefined
          ? [...(await this.source.others())]
          : [];
      this.applyFilters();
    } catch {
      // A store that cannot list is a store with nothing to show, not a crash.
      this.rows = [];
    }
    this.trackGrowth();

    this.keepSelection();
    if (this.mode === "detail") {
      // A process refreshes the output it follows; a loop refreshes the prompt
      // file a fire may have rewritten. Both are reads of the outside world, and
      // each kind's page says which read it needs.
      const shown = this.detailRow();
      const page = shown === undefined ? undefined : PAGE_KINDS[shown.task.kind];
      if (page?.read !== undefined) await page.read(this);
    }
    if (this.mode === "source") await this.readSourceHistory();
    if (this.mode === "iteration") {
      const open = this.detailRow();
      if (
        open === undefined ||
        open.task.kind !== "prompt-loop" ||
        this.currentIteration(open.task) === undefined
      ) {
        // The open iteration fell out of the store's history cap, or its loop vanished.
        this.mode = "detail";
      }
    }
  }

  /**
   * Recompute what the reader may open: the page's roots, then the status filter,
   * then the query. A child record is never a row, so a fire or a step can never
   * pull its parent in (ADR-0014); the counts stay over every record and never
   * follow either narrowing (ADR-0012).
   */
  applyFilters(): void {
    applyFilters(this);
  }

  /**
   * Where the query lands on a row, or undefined when it misses. A chain row
   * displays its step names, so those are matchable words; nothing a row does not
   * display — a step's command, a fire's id — can bring a row back (ticket #27).
   */
  matchField(task: Task): RowMatch | undefined {
    return matchField(this, task);
  }

  /**
   * Hold the selected task across a refresh or a narrower query, or fall back to
   * the first row. Ranking can lift the held task above the scroll window, so the
   * window follows it; a query never hides the row a reader is standing on.
   */
  keepSelection(): void {
    keepSelection(this);
  }
  /**
   * Remember how much each task grew since the last look, so a list row can say
   * `+4.1KB ↑` the way a file manager shows a download. A finished task keeps its
   * final size and shows no arrow.
   */
  trackGrowth(): void {
    trackGrowth(this);
  }

  /** The `+size ↑` a still-growing task shows for a few seconds after a refresh. */
  growthText(row: PanelTaskView): string {
    return growthText(this, row);
  }
  render(width: number): string[] {
    // Field values are cut against the frame they sit in, so the frame never has to
    // re-measure text that already carries colour.
    this.renderWidth = width;
    // Detail pages plan against the pane's size; the list and settings pages keep
    // the panel at one fixed height so the dock never jumps.
    const fixed = this.mode !== "detail" && this.mode !== "iteration" && this.mode !== "source";
    const rows = this.tui.terminal === undefined ? DEFAULT_RENDER_ROWS : this.tui.terminal.rows;
    const panelHeight = this.currentSettings().panelHeight;
    this.renderHeight = fixed ? fixedPanelHeight(rows, panelHeight) : panelHeightBudget(rows);
    const lines =
      this.mode === "settings"
        ? renderSettingsView(this, width)
        : this.mode === "source"
          ? renderSourceDetail(this, width)
          : this.mode === "iteration"
            ? renderIterationDetail(this, width)
            : this.mode === "detail"
              ? renderDetail(this, width)
              : renderList(this, width);
    return fixed ? padPanelHeight(lines, this.renderHeight, this.theme, width) : lines;
  }

  /** The keyboard model lives in `input.ts`; this is the component's one entry. */
  handleInput(data: string): void {
    handlePanelInput(this, data);
  }

  /** Remember the open page for the next panel; only a tab key changes it. */
  remember(tab: PanelTab): void {
    rememberPanelTab(tab);
  }

  invalidate(): void {
    this.paint();
  }

  dispose(): void {
    if (this.timer !== undefined) clearInterval(this.timer);
  }
  // ---- intents -------------------------------------------------------------
  // The keyboard says what the reader asked for, never which field moves. Every
  // change the panel allows is a method here, so `input.ts` writes no field and a
  // state no key can reach cannot be built by one.

  /** Say something in the notice line: the answer to a key that could not act. */
  notify(text: string | undefined): void {
    this.notice = text;
    this.paint();
  }

  /** `/` — the next keystrokes are a query, not a command. */
  beginSearch(): void {
    beginSearch(this);
  }

  /** `alt+q` in search — the query stays on screen, the keys go back to commands. */
  endSearch(): void {
    endSearch(this);
  }

  /** Re-filter on a new query and paint; every record is already in hand. */
  enterQuery(query: string): void {
    enterQuery(this, query);
  }

  /** Move the list cursor by `delta`, keeping the selected row on screen. */
  moveCursor(delta: number): void {
    moveCursor(this, delta);
  }

  /** Point the list at one row, without moving the window. */
  selectRow(id: string | undefined): void {
    this.selectedId = id;
  }

  /** Enter on the list: open the selected record, or say there is nothing to open. */
  openPage(): void {
    openPage(this);
  }

  /** `w` on the list: open the selected event loop's source, or the first source. */
  openSource(): void {
    openSource(this);
  }

  /** Scroll the source page's newest-first history window. */
  scrollSource(delta: number): void {
    scrollSource(this, delta);
  }

  /** `Tab` / `Shift+Tab` on a source page: walk the listed sources. */
  switchSource(delta: number): void {
    switchSource(this, delta);
  }

  /** Enter on a fire: the process record it left behind, at its own tail. */
  openProcessPage(taskId: string, fire: number): void {
    openProcessPage(this, taskId, fire);
  }

  /**
   * `←` from a fire: the record it was started by, without leaving the detail.
   * The fire's own page emptied the prompt block, so the way back reads it again
   * rather than leaving a hole until the next refresh tick.
   */
  showDetailOf(id: string | undefined): void {
    showDetailOf(this, id);
  }

  /** Enter on an iteration: the calls of one turn. */
  openIterationPage(fire: number): void {
    openIterationPage(this, fire);
  }

  /** `←` out of a detail: back to the list the reader came from. */
  backToList(): void {
    backToList(this);
  }

  /** `←` out of an iteration: back to the detail of the loop it belongs to. */
  backToLoopPage(): void {
    backToLoopPage(this);
  }

  /** `←` out of a loop detail: the fire cursor has no meaning in the list. */
  clearFireCursor(): void {
    clearFireCursor(this);
  }

  /** `←` out of an iteration detail: the next one opens at its own top. */
  clearCallCursor(): void {
    clearCallCursor(this);
  }

  /** Walk the newest-first history, keeping the picked fire and its window. */
  showFire(fire: number, index: number): void {
    showFire(this, fire, index);
  }

  /** Two new lines come from the reader scrolling back through the output. */
  scrollTail(delta: number): void {
    scrollTail(this, delta);
  }

  /** `r`, or scrolling back to the newest line: read the tail again and follow it. */
  followTail(): void {
    followTail(this);
  }

  /** Move the call cursor inside one iteration, never past its oldest call. */
  scrollCalls(delta: number, calls: number): void {
    scrollCalls(this, delta, calls);
  }

  /** A page key: take the whole keyboard to that page and drop the detail behind it. */
  selectPage(next: PanelTab): void {
    selectPage(this, next);
  }

  /**
   * `f` walks all → running → failed → done → signal inside the open page, and
   * round again. The order lives in `PANEL_FILTERS`; this method reads it.
   */
  cycleFilter(): void {
    cycleFilter(this);
  }

  /** `o`: add or drop the rows another session started, read-only (ticket #27). */
  toggleOthers(): void {
    toggleOthers(this);
  }
  /** Current four-layer settings snapshot, refreshing from the source when available. */
  currentSettings(): Settings {
    if (this.cachedSettings === undefined) {
      this.cachedSettings = this.source.settings?.() ?? readSettings({ env: {} });
    }
    return this.cachedSettings;
  }

  /** `s` on the list: open the four-layer settings view (ADR-0029). */
  openSettings(): void {
    openSettings(this);
  }

  /** `←` or `Esc` from the settings view: return to the task list. */
  closeSettings(): void {
    closeSettings(this);
  }

  /** Ask the opener to close and reopen this panel in the new placement (ADR-0050). */
  requestReopen(): void {
    if (this.reopen === undefined) {
      this.paint();
      return;
    }
    this.reopen({
      settingsScope: this.settingsScope,
      settingsTab: this.settingsTab,
      settingsQuery: this.settingsQuery,
      settingsIndex: this.settingsIndex,
    });
  }

  /** `t` or `Tab` in the settings view: switch the target file between project and agent. */
  toggleSettingsScope(): void {
    toggleSettingsScope(this);
  }

  /** `Tab` / `Shift+Tab` on the settings page: next or previous tab (ADR-0047). */
  switchSettingsTab(delta: number): void {
    switchSettingsTab(this, delta);
  }

  /** A printable character on the settings page: it is search text (ADR-0047). */
  enterSettingsQuery(text: string): void {
    enterSettingsQuery(this, text);
  }

  /** `alt+r` on the settings page: reset the selected setting to its default (or remove the selected template). */
  resetSelectedSetting(): void {
    resetSelectedSetting(this);
  }

  /** `↑` / `↓` on the settings page: walk the open tab's rows. */
  moveSettingsCursor(delta: number): void {
    moveSettingsCursor(this, delta);
  }

  /** `Enter` in the settings view: cycle an enum/toggle key or open inline text edit. */
  activateSelectedSetting(): void {
    activateSelectedSetting(this);
  }

  /** Update the inline text draft while editing a numeric or path setting. */
  enterSettingsDraft(draft: string): void {
    enterSettingsDraft(this, draft);
  }

  /** `Esc` or `alt+q` while editing a setting value: discard the draft and stay in settings. */
  cancelSettingEdit(): void {
    cancelSettingEdit(this);
  }

  /** `Enter` while editing a setting value: validate and write the draft to the active target file. */
  commitSettingEdit(): void {
    commitSettingEdit(this);
  }

  /** The next press becomes the open shortcut row's key (ADR-0039). */
  captureShortcutKey(data: string): void {
    captureShortcutKey(this, data);
  }

  /** The merged catalog the settings view lists; a read-only view shows none. */
  currentTemplates(): TemplateCatalog {
    return (
      this.cachedTemplates ?? this.source.templates?.() ?? { templates: new Map(), problems: [] }
    );
  }
  saveDetailAsTemplate(): void {
    saveDetailAsTemplate(this);
  }
  /** Removes the template under the cursor from the file the settings page is showing. */
  clearSelectedTemplateFromFile(): void {
    clearSelectedTemplateFromFile(this);
  }

  // ---- data ----------------------------------------------------------------
  detailRow(): PanelTaskView | undefined {
    return (
      this.rows.find((row) => row.task.id === this.detailId) ??
      // A fire is not a row, so a fire detail is found among the children: the
      // panel opened it from its loop, and `←` goes back there (ADR-0014).
      this.allRows.find((row) => row.task.id === this.detailId)
    );
  }

  /** The iteration under the cursor, or the newest one when the store trimmed the pick. */
  currentIteration(task: PromptLoopTask): Iteration | undefined {
    if (this.iterationFire !== undefined) {
      const found = task.iterations.find((iteration) => iteration.fire === this.iterationFire);
      if (found !== undefined) return found;
    }
    return task.iterations.at(-1);
  }

  /** The fire under the cursor, or the newest one when the history cap trimmed it. */
  currentFire(task: CmdLoopTask): FireRecord | undefined {
    if (this.iterationFire !== undefined) {
      const found = task.fireHistory.find((fire) => fire.fire === this.iterationFire);
      if (found !== undefined) return found;
    }
    return task.fireHistory.at(-1);
  }

  /**
   * The open loop's prompt file, read through the loop's own layer: the panel
   * never joins a path or opens a file. A source that cannot read prompt files,
   * a chain, or a process leaves nothing here, and the page then says nothing
   * about a prompt rather than something wrong.
   */
  async readPrompt(): Promise<void> {
    await readPrompt(this);
  }

  /** Read the open event loop's source history. */
  async readEventHistory(): Promise<void> {
    await readEventHistory(this);
  }

  /** Read the open source detail page's history. */
  async readSourceHistory(): Promise<void> {
    await readSourceHistory(this);
  }

  async readTail(): Promise<void> {
    await readTail(this);
  }

  enqueue(work: () => Promise<void>): void {
    this.pending = this.pending.then(work, work).catch(() => undefined);
  }

  paint(): void {
    this.tui.requestRender();
  }

  // ---- drawing -------------------------------------------------------------

  /**
   * The box the whole panel lives in: a border, a tinted title band carrying the
   * counts, the body, then the keys. It mirrors the panel this plugin replaces so
   * the eye lands in the same place; colours still come from theme tokens.
   */
  frame(title: string, subtitle: string, body: string[], footer: string, width: number): string[] {
    return frame(this.theme, title, subtitle, body, footer, width);
  }
}
