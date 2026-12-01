/**
 * The `/tasks` panel: one overlay over every task in the session, list and detail.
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
import { readSettings, type SettingScope, type Settings } from "../../tasks/base/settings.js";
import type { CmdLoopTask, FireRecord, PromptLoopTask, Task } from "../../tasks/base/task.js";
import type { Iteration } from "../../tasks/loop/iteration.js";
import type { PromptPreview } from "../../tasks/loop/prompt-file.js";
import type { TemplateCatalog } from "../../tasks/process/templates.js";
import {
  activateSelectedSetting,
  cancelSettingEdit,
  clearSelectedSettingFromFile,
  clearSelectedTemplateFromFile,
  closeSettings,
  commitSettingEdit,
  enterSettingsDraft,
  moveSettingsCursor,
  moveTemplateCursor,
  onTemplateList,
  openSettings,
  saveDetailAsTemplate,
  toggleSettingsScope,
} from "./config.js";
import { renderDetail, renderIterationDetail } from "./detail.js";
import { messageOf, tailLines } from "./format.js";
import { frame } from "./frame.js";
import { handlePanelInput } from "./input.js";
import { renderList } from "./list.js";
import {
  DEFAULT_PANEL_FILTER,
  DEFAULT_RENDER_ROWS,
  DETAIL_TAIL_LINES,
  type PanelFilter,
  type PanelMode,
  type PanelSource,
  type PanelTab,
  type PanelTaskView,
  type PanelTerminal,
  panelHeightBudget,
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
  scrollCalls,
  scrollTail,
  selectPage,
  showDetailOf,
  showFire,
  toggleOthers,
} from "./navigation.js";
import { mostRecentlyChangedFirst } from "./order.js";
import type { RowMatch } from "./query.js";
import { applyFilters, growthText, keepSelection, matchField, trackGrowth } from "./selection.js";
import { renderSettingsView } from "./settings-view.js";
import type { PanelView } from "./view.js";

export * from "./format.js";
export * from "./keys.js";
export * from "./model.js";
export * from "./query.js";
export * from "./row-filter.js";
export * from "./settings-view.js";

/** Refresh period; the tail of a running task should look alive. */
const REFRESH_MS = 1000;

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
  settingsDraft = "";
  /** The template under the settings cursor; 0 is the first one, used once the cursor reaches the template list. */
  templateIndex = 0;
  cachedSettings: Settings | undefined;
  cachedTemplates: TemplateCatalog | undefined;
  /** Bytes each task had at the previous refresh, so the list can show `+4.1KB ↑`. */
  readonly lastBytes = new Map<string, number>();
  readonly recentGrowth = new Map<string, { bytes: number; at: number }>();
  /** Serialises async work so a keypress never races the refresh it started. */
  pending: Promise<void> = Promise.resolve();

  constructor(options: TasksPanelOptions) {
    this.tui = options.tui;
    this.theme = options.theme;
    this.done = options.done;
    this.source = options.source;
    this.now = options.now ?? Date.now;
    const refreshMs = options.refreshMs ?? REFRESH_MS;
    if (refreshMs > 0) {
      this.timer = setInterval(() => {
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

  /** Reload rows, and the detail tail while it is being followed. */
  async refresh(): Promise<void> {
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
      // file a fire may have rewritten. Both are reads of the outside world.
      if (this.following && this.detailRow()?.task.kind === "process") await this.readTail();
      if (this.detailRow()?.task.kind === "prompt-loop") await this.readPrompt();
    }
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
    // A real terminal answers how tall the pane is; pi's overlay clamps the frame
    // to this budget and cuts from the top, so the pages plan against it.
    this.renderHeight =
      this.tui.terminal === undefined
        ? DEFAULT_RENDER_ROWS
        : panelHeightBudget(this.tui.terminal.rows);
    if (this.mode === "settings") return renderSettingsView(this, width);
    if (this.mode === "iteration") return renderIterationDetail(this, width);
    return this.mode === "detail" ? renderDetail(this, width) : renderList(this, width);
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

  /** `t` or `Tab` in the settings view: switch the target file between project and agent. */
  toggleSettingsScope(): void {
    toggleSettingsScope(this);
  }

  /** `↑` / `↓` in the settings view: move across the platform's setting keys. */
  /** `↑` / `↓` in the settings view: settings first, then the template list (ADR-0029). */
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

  /** `d` in the settings view: remove the selected setting from the active target file. */
  clearSelectedSettingFromFile(): void {
    clearSelectedSettingFromFile(this);
  }

  /** The merged catalog the settings view lists; a read-only view shows none. */
  currentTemplates(): TemplateCatalog {
    return (
      this.cachedTemplates ?? this.source.templates?.() ?? { templates: new Map(), problems: [] }
    );
  }
  /** The cursor sits on the template list when it has walked past every setting row. */
  onTemplateList(): boolean {
    return onTemplateList(this);
  }
  moveTemplateCursor(delta: number): void {
    moveTemplateCursor(this, delta);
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
    const row = this.detailRow();
    const id = this.detailId;
    this.promptPreview = undefined;
    if (row?.task.kind !== "prompt-loop" || id === undefined) return;
    if (this.source.prompt === undefined) return;
    try {
      const preview = await this.source.prompt(id, row.sessionId);
      // The reader may have moved on while the file was being read.
      if (this.detailId !== id) return;
      this.promptPreview = preview;
    } catch {
      // The loop's own layer never throws; a source that does has nothing to show,
      // and the page draws no prompt block rather than a guessed one.
      this.promptPreview = undefined;
    }
  }

  async readTail(): Promise<void> {
    // Only a process task has an output file; a loop detail never asks the source for one.
    const row = this.detailRow();
    if (row?.task.kind !== "process") return;
    const id = this.detailId;
    if (id === undefined) return;
    try {
      // A row `o` brought in reads the output from its own session's store, which is
      // still only a read: the file belongs to that session, not to this panel.
      const tail = await this.source.tail(id, row.sessionId);
      this.detailLines = tail === undefined ? [] : tailLines(tail.text, DETAIL_TAIL_LINES);
      this.detailTruncated = tail?.truncated === true;
      this.detailError = undefined;
    } catch (error) {
      // An unreadable file keeps the metadata on screen and explains itself below.
      this.detailError = messageOf(error);
    }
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
