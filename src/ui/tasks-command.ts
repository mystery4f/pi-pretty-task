/**
 * The `/pretty-task-tasks` command: it opens the panel and, once the panel is gone, leaves
 * exactly one status-line summary in its place (#10, ADR 0003).
 *
 * This module is the seam between pi's command API and the panel: it builds the
 * session scope, binds the panel to the store, and publishes the summary widget.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { readdir } from "node:fs/promises";
import { basename, join } from "node:path";
import type {
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionUIContext,
} from "@earendil-works/pi-coding-agent";
import {
  DEFAULT_PANEL_POSITION,
  type SettingScope,
  type Settings,
  type SettingsPatch,
} from "../config/settings.js";
import {
  RUNTIME_STATE_DIRECTORY,
  sessionTaskDirectory,
  type TaskScope,
} from "../tasks/base/runtime-state.js";
import { defaultShortcuts, type Shortcuts } from "../tasks/base/shortcut.js";
import type { Task } from "../tasks/base/task.js";
import type { ChainTasks, ChainTaskView } from "../tasks/chain/chain-tasks.js";
import type { EventRuntime } from "../tasks/loop/event-runtime.js";
import type { LoopTasks, LoopTaskView } from "../tasks/loop/loop-tasks.js";
import { readPromptPreview } from "../tasks/loop/prompt-file.js";
import type { ProcessTasks, ProcessTaskView } from "../tasks/process/process-tasks.js";
import type { TemplateCatalog, TemplatePatch } from "../tasks/process/templates.js";
import type { WaitingCounts } from "../tasks/process/waiting.js";
import { PANEL_MARGIN, rowOf, type SettingsResumeState } from "./panel/model.js";
import {
  DETAIL_TAIL_LINES,
  type PanelSource,
  type PanelTaskView,
  type PanelWakeSource,
  TasksPanel,
} from "./panel/tasks-panel.js";
import { readScopeTasks } from "./scope-tasks.js";
import { SummaryWidget, type SummaryWidgetState } from "./summary-widget.js";

/**
 * The panel's door has two forms, and they are different kinds of thing:
 *
 * - `TASKS_SHORTCUT` is a **key**: pi binds it, the panel can be opened without
 *   typing, and it may appear in a key list (the status line, the README's keys, the
 *   animation's key trail).
 * - `TASKS_COMMAND` is **text**: it has to be typed after a slash, it is not a key,
 *   and it never belongs in a key list.
 *
 * Both open the same panel. The status line, the README and the animation's legend
 * quote `TASKS_HINT` instead of writing the door again — three copies of one string
 * is how a hint and a shortcut drift apart.
 */

/** Command name the user types, without the leading slash: the door's typing form. */
export const TASKS_COMMAND = "pretty-task-tasks";

/** The pair a load with no configuration binds: the platform's own defaults (ADR-0037). */
const DEFAULT_SHORTCUTS = defaultShortcuts(process.platform);

/**
 * The door's default pressable form, in pi's KeyId syntax. What a session binds is
 * `settings.shortcuts.tasks`; this is the value a default load starts from.
 */
export const TASKS_SHORTCUT = DEFAULT_SHORTCUTS.tasks.keyId;

/** The same key as a person writes it — generated from the KeyId, never hand-written. */
export const TASKS_SHORTCUT_LABEL = DEFAULT_SHORTCUTS.tasks.label;

/** The typing form as a person writes it: a command, not a key. */
export const TASKS_COMMAND_LABEL = `/${TASKS_COMMAND}`;

/**
 * How the status line names the way back in, for the default door. A load that
 * configured another key names its own through `tasksHint`; a terminal that never
 * delivers the shortcut still prints the command, so the hint is never the only door.
 */
export const TASKS_HINT = tasksHint(DEFAULT_SHORTCUTS);

/** The same hint for one load's door: `/pretty-task-tasks or Alt+Shift+B`. */
export function tasksHint(shortcuts: Shortcuts): string {
  return `${TASKS_COMMAND_LABEL} or ${shortcuts.tasks.label}`;
}

/** Widget slot this package owns; the summary card above the editor, replaced in place. */
export const SUMMARY_KEY = "pi-pretty-task";

/** Kept for the footer readers of the earlier build; the summary moved above the editor. */
export const STATUS_LINE_KEY = SUMMARY_KEY;

/**
 * The one line that stands in for the panel while it is closed: how many tasks
 * are running, how many have ended, and how to get the panel back. It lives just
 * above the editor — the footer row is shared with every other extension and the
 * count gets lost there.
 */
export function statusLineText(tasks: readonly Task[], hint: string = TASKS_HINT): string {
  const running = tasks.filter((task) => task.status === "running").length;
  // A signal is counted beside the running count, not instead of it: the loop is
  // still live and its condition is still raised (ADR-0018).
  const signalled = tasks.filter(
    (task) => task.kind === "cmd-loop" && task.signalRaised === true,
  ).length;
  const finished = tasks.length - running;
  const parts: string[] = [];
  if (running > 0) parts.push(`${String(running)} running`);
  if (signalled > 0) parts.push(`${String(signalled)} signal`);
  if (finished > 0) parts.push(`${String(finished)} finished`);
  return `${parts.join(" · ")} · ${hint}`;
}

/**
 * Bind the panel to one session's stores. The panel asks for every record once and
 * decides for itself which ones get a row; it still only ever sees these four calls,
 * so it cannot signal a process, fire a loop or bypass the stores' rules.
 */
/** Hooks connecting the panel's settings view to the four-layer settings reader and atomic writer. */
export interface PanelSettingsBindings {
  readonly settings: (cwd?: string) => Settings;
  readonly updateSettings: (
    cwd: string,
    scope: SettingScope,
    patch: SettingsPatch,
  ) => Promise<Settings>;
  readonly templates: (cwd?: string) => TemplateCatalog;
  readonly updateTemplates: (
    cwd: string,
    scope: SettingScope,
    patch: TemplatePatch,
  ) => Promise<TemplateCatalog>;
}

export function panelSourceFor(
  processes: ProcessTasks,
  loops: LoopTasks,
  chains: ChainTasks,
  scope: TaskScope,
  now: () => number = Date.now,
  waiting?: () => WaitingCounts,
  settingsBindings?: PanelSettingsBindings,
  shortcuts: Shortcuts = defaultShortcuts(process.platform),
  eventRuntime?: EventRuntime,
): PanelSource {
  // One projection builds every row; these three only say which field of their own
  // a view adds to it, so a new row field cannot reach one kind and miss another.
  const processRow = (view: ProcessTaskView, sessionId?: string): PanelTaskView =>
    rowOf(view.task, now(), { outputBytes: view.outputBytes, sessionId });
  const loopRow = (view: LoopTaskView, sessionId?: string): PanelTaskView =>
    rowOf(view.task, now(), { untilNextFireMs: view.untilNextFireMs, sessionId });
  const chainRow = (view: ChainTaskView, sessionId?: string): PanelTaskView =>
    rowOf(view.task, now(), { sessionId });

  return {
    sessionId: scope.sessionId,
    // The load-time pair: the hint above the panel's keys names the key pi is really
    // listening for, not whatever a settings file says since (ADR-0037).
    shortcuts,
    // Waiting calls come from one counter, never from the panel adding kinds up:
    // a foreground run belongs to the session's runner, a blocked call to the store,
    // and only the release policy sees all of them (ADR-0020, ADR-0025, ticket #71).
    ...(waiting === undefined ? {} : { waiting }),
    ...(eventRuntime === undefined
      ? {}
      : {
          async wakeSources(): Promise<readonly PanelWakeSource[]> {
            const state = await eventRuntime.wakeSources(scope);
            const stats = new Map<
              string,
              { lastEventAt?: number; lastError?: string; errorAt: number }
            >();
            for (const view of await loops.list(scope)) {
              const task = view.task;
              if (task.kind !== "event-loop") continue;
              const sourceId = task.trigger.source;
              const entry = stats.get(sourceId) ?? { errorAt: 0 };
              if (
                task.lastEventAt !== undefined &&
                (entry.lastEventAt === undefined || task.lastEventAt > entry.lastEventAt)
              ) {
                entry.lastEventAt = task.lastEventAt;
              }
              const errorAt = task.lastFailureAt ?? 0;
              if (task.lastError !== undefined && errorAt >= entry.errorAt) {
                entry.lastError = task.lastError;
                entry.errorAt = errorAt;
              }
              stats.set(sourceId, entry);
            }
            return state.sources.map((entry) => {
              const id =
                entry.id ?? (entry.file === undefined ? entry.layer : basename(entry.file));
              const stateName =
                entry.status === "loaded"
                  ? "found"
                  : entry.status === "pending"
                    ? "pending"
                    : entry.code === "read-failed" ||
                        entry.code === "import-failed" ||
                        entry.code === "factory-failed"
                      ? "failed"
                      : "skipped";
              const listeners =
                entry.id === undefined
                  ? []
                  : [
                      ...new Set(
                        state.listeners
                          .filter((record) => record.sourceId === entry.id)
                          .map((record) => record.sessionId),
                      ),
                    ];
              const activity = entry.id === undefined ? undefined : stats.get(entry.id);
              return {
                id,
                layer: entry.layer,
                state: stateName,
                ...(entry.describe === undefined ? {} : { describe: entry.describe }),
                ...(entry.reason === undefined ? {} : { reason: entry.reason }),
                listeners,
                ...(activity?.lastEventAt === undefined
                  ? {}
                  : { lastEventAt: activity.lastEventAt }),
                ...(activity?.lastError === undefined ? {} : { lastError: activity.lastError }),
              };
            });
          },
        }),
    ...(settingsBindings === undefined
      ? {}
      : {
          settings: () => settingsBindings.settings(scope.cwd),
          updateSettings: (targetScope, patch) =>
            settingsBindings.updateSettings(scope.cwd, targetScope, patch),
        }),
    ...(settingsBindings === undefined
      ? {}
      : {
          templates: () => settingsBindings.templates?.(scope.cwd),
          updateTemplates: (targetScope, patch) =>
            settingsBindings.updateTemplates(scope.cwd, targetScope, patch),
        }),
    async list() {
      // Children are listed too: the header counts them even when no page shows them
      // as a row, and a chain's detail resolves its steps by id (ADR-0014).
      const read = await readScopeTasks({ processes, loops, chains }, scope);
      return [
        ...read.processes.map((view) => processRow(view)),
        ...read.loops.map((view) => loopRow(view)),
        ...read.chains.map((view) => chainRow(view)),
      ];
    },
    async others() {
      // Other sessions lose nothing by being seen: each keeps its own store under the
      // same runtime root, so the directories there name them. A session whose store
      // cannot be read drops out alone and never hides this session's own rows.
      const mine = sessionTaskDirectory(scope.cwd, scope.sessionId);
      const entries = await readdir(join(scope.cwd, RUNTIME_STATE_DIRECTORY), {
        withFileTypes: true,
      });
      const rows: PanelTaskView[] = [];
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        if (sessionTaskDirectory(scope.cwd, entry.name) === mine) continue;
        try {
          const other: TaskScope = { cwd: scope.cwd, sessionId: entry.name };
          const read = await readScopeTasks({ processes, loops, chains }, other);
          // The session is part of the row from the start, never a tag spread on
          // afterwards: a borrowed record is read-only, and its row says whose it is.
          rows.push(
            ...read.processes.map((view) => processRow(view, entry.name)),
            ...read.loops.map((view) => loopRow(view, entry.name)),
            ...read.chains.map((view) => chainRow(view, entry.name)),
          );
        } catch {
          // One unreadable session is not a reason to hide the rest.
        }
      }
      return rows;
    },
    async prompt(id, sessionId) {
      // The prompt is a file the loop's own layer writes and reads, so the panel
      // asks that layer for its path, its first lines and its time (ticket #48).
      const owner = sessionId === undefined ? scope : { ...scope, sessionId };
      return readPromptPreview(sessionTaskDirectory(owner.cwd, owner.sessionId), id);
    },
    async tail(id, sessionId) {
      const logs = await processes.logs(
        sessionId === undefined ? scope : { ...scope, sessionId },
        id,
        { lines: DETAIL_TAIL_LINES },
      );
      return logs?.tail;
    },
    async stop(id) {
      // A loop is stopped by ending its schedule; a chain by stopping the step it is
      // on and telling every later step it never got its turn (ADR-0013, ADR-0014);
      // a process by killing its tree.
      const loop = await loops.get(scope, id);
      if (loop !== undefined) {
        const result = await loops.update({ ...scope, id, action: "complete" });
        if (result === undefined) return undefined;
        return { outcome: result.outcome, view: loopRow(result.view) };
      }
      const chain = await chains.get(scope, id);
      if (chain !== undefined) {
        const result = await chains.stop(scope, id);
        if (result === undefined) return undefined;
        // A survivor says why: the outcome alone would read like part of the kill
        // that failed, and the reader is owed the sentence the supervisor gave.
        const why = result.detail === undefined ? "" : ` · ${result.detail}`;
        const step =
          result.step === undefined
            ? {}
            : { detail: `step ${result.step.task.id} ${result.step.task.status}${why}` };
        return { outcome: result.outcome, view: chainRow(result.view), ...step };
      }
      return processes.stop(scope, id);
    },
    async rerun(id) {
      // Rerunning adds a row; it never rewrites the record the reader is looking at.
      const again = await processes.rerun(scope, id);
      return again === undefined
        ? undefined
        : rowOf(again.task, now(), { outputBytes: again.outputBytes });
    },
  };
}

/**
 * Register `/pretty-task-tasks`. The panel takes the editor slot as an inline dialog, and the only lasting
 * trace of it is one status line — never a widget, never a footer.
 */
export function registerTasksCommand(
  pi: ExtensionAPI,
  processes: ProcessTasks,
  loops: LoopTasks,
  chains: ChainTasks,
  waiting?: () => WaitingCounts,
  settingsBindings?: PanelSettingsBindings,
  shortcuts: Shortcuts = defaultShortcuts(process.platform),
  summary: SummaryWidgetState = { expanded: false },
  now: () => number = Date.now,
  eventRuntime?: EventRuntime,
): void {
  pi.registerCommand(TASKS_COMMAND, {
    description: "Open the task panel: background processes, loops and chains",
    handler: async (_args, ctx) => {
      await openPanel(
        ctx,
        processes,
        loops,
        chains,
        waiting,
        settingsBindings,
        shortcuts,
        summary,
        now,
        eventRuntime,
      );
    },
  });
  // The status line advertises this key, so it has to work: the panel is the only
  // way to a running task's output without a tool call.
  // The key this load binds, not the package's default: a configured door has to be
  // the key pi answers to, or the status line advertises a key nobody listens for.
  pi.registerShortcut(shortcuts.tasks.keyId, {
    description: "Open the task panel",
    handler: async (ctx) => {
      await openPanel(
        ctx,
        processes,
        loops,
        chains,
        waiting,
        settingsBindings,
        shortcuts,
        summary,
        now,
        eventRuntime,
      );
    },
  });
}

/** What the panel needs from a command or shortcut context; both provide it. */
type PanelContext = Pick<
  ExtensionCommandContext,
  "cwd" | "hasUI" | "mode" | "sessionManager" | "ui"
>;

async function openPanel(
  ctx: PanelContext,
  processes: ProcessTasks,
  loops: LoopTasks,
  chains: ChainTasks,
  waiting?: () => WaitingCounts,
  settingsBindings?: PanelSettingsBindings,
  shortcuts: Shortcuts = defaultShortcuts(process.platform),
  summary: SummaryWidgetState = { expanded: false },
  now: () => number = Date.now,
  eventRuntime?: EventRuntime,
): Promise<void> {
  const ui = ctx.ui;
  if (ctx.mode !== "tui" || !ctx.hasUI) {
    ui.notify(
      "The task panel needs the interactive UI; use pretty_task_bg_status and pretty_task_bg_logs here.",
      "warning",
    );
    return;
  }
  const scope: TaskScope = { cwd: ctx.cwd, sessionId: ctx.sessionManager.getSessionId() };
  const source = panelSourceFor(
    processes,
    loops,
    chains,
    scope,
    now,
    waiting,
    settingsBindings,
    shortcuts,
    eventRuntime,
  );

  const placementOf = (): Settings["panelPosition"] =>
    settingsBindings?.settings(ctx.cwd).panelPosition ?? DEFAULT_PANEL_POSITION;
  let placement = placementOf();
  let resumeSettings: SettingsResumeState | undefined;
  for (;;) {
    let reopenState: SettingsResumeState | undefined;
    await ctx.ui.custom<void>(
      (tui, theme, _keybindings, done) =>
        new TasksPanel({
          tui,
          theme,
          done: () => done(undefined),
          source,
          ...(resumeSettings === undefined ? {} : { resumeSettings }),
          reopen: (state) => {
            reopenState = state;
            done(undefined);
          },
        }),
      placement === "overlay"
        ? {
            overlay: true,
            overlayOptions: () => ({ width: "90%", margin: PANEL_MARGIN }),
          }
        : undefined,
    );
    if (reopenState === undefined) break;
    resumeSettings = reopenState;
    placement = placementOf();
  }

  await publishStatus(ui, processes, loops, chains, scope, shortcuts, summary, now);
}

/**
 * Replace the summary card of both kinds. With no task there is nothing to
 * count, so the card is removed rather than left saying zero (ADR-0051).
 */
export async function publishStatus(
  ui: ExtensionUIContext,
  processes: ProcessTasks,
  loops: LoopTasks,
  chains: ChainTasks,
  scope: TaskScope,
  shortcuts: Shortcuts = defaultShortcuts(process.platform),
  summary: SummaryWidgetState = { expanded: false },
  now: () => number = Date.now,
): Promise<void> {
  const publish = (views: readonly PanelTaskView[], folded: string): void => {
    summary.lastPublished = folded;
    ui.setWidget(
      SUMMARY_KEY,
      (tui, theme) =>
        new SummaryWidget({
          folded,
          views,
          now,
          theme,
          isExpanded: () => summary.expanded,
          onToggle: () => {
            summary.expanded = !summary.expanded;
            tui.requestRender();
          },
        }),
      { placement: "aboveEditor" },
    );
  };
  try {
    // Every record is counted, children included (ADR-0014): a fire that fails every
    // ten seconds has to show up in the line even though no page gives it a row.
    const read = await readScopeTasks({ processes, loops, chains }, scope);
    const at = now();
    const views: PanelTaskView[] = [
      ...read.processes.map((view) => rowOf(view.task, at, { outputBytes: view.outputBytes })),
      ...read.loops.map((view) =>
        rowOf(
          view.task,
          at,
          view.untilNextFireMs === undefined ? {} : { untilNextFireMs: view.untilNextFireMs },
        ),
      ),
      ...read.chains.map((view) => rowOf(view.task, at)),
    ];
    if (views.length === 0) {
      if (summary.lastPublished !== null) {
        ui.setWidget(SUMMARY_KEY, undefined);
        summary.lastPublished = null;
      }
      return;
    }
    const folded = statusLineText(
      views.map((view) => view.task),
      tasksHint(shortcuts),
    );
    if (!summary.expanded && summary.lastPublished === folded) return;
    publish(views, folded);
  } catch {
    // The count is a courtesy: a store that cannot list still gets the way back in.
    publish([], tasksHint(shortcuts));
  }
}
