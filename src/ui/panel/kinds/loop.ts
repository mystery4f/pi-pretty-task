/**
 * The loop page: two schedules share one row layout (fires, streak, retry, next
 * fire) and differ in what they count, what they read and how their detail opens.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { matchesKey, visibleWidth } from "@earendil-works/pi-tui";
import { WAKE_HISTORY_DETAIL_ROWS } from "../../../sources/history.js";
import { canonicalWakeParams } from "../../../sources/params.js";
import { formatAge, formatClockTime, formatDuration } from "../../../tasks/base/format.js";
import type { CmdLoopTask, PromptLoopTask } from "../../../tasks/base/task.js";
import { guardText } from "../../../tasks/base/task.js";
import { STATUS_COLOUR } from "../../status-colour.js";
import { detailWindowRows, stopSelected } from "../actions.js";
import { failureStreak, firesText, openRetry, retryText } from "../format.js";
import type { TaskKindPage } from "../kind.js";
import type { PanelTaskView } from "../model.js";
import { readEventHistory, readPrompt } from "../reader.js";
import { renderCommandLoopDetail } from "../render-command-loop.js";
import { renderLoopDetail } from "../render-loop.js";
import {
  block,
  detailRows,
  field,
  fitFields,
  promptBlock,
  sessionField,
  updatedText,
} from "../render-parts.js";
import type { TasksPanel } from "../tasks-panel.js";
import type { PanelView } from "../view.js";

/**
 * A loop has no exit code and no bytes: it reports the fires it made and how long
 * until the next one, which is the whole question while it is running. A failure
 * streak sits next to the count, and the wait it pushed out is labelled a backoff
 * so the two read together (ADR-0017).
 */
function loopNumbers(row: PanelTaskView, now: number, room: number): string {
  const task = row.task;
  if (task.kind !== "prompt-loop" && task.kind !== "cmd-loop") return "";
  const elapsed = formatDuration(row.elapsedMs);
  const age = ` · ${formatAge(Math.max(0, now - task.updatedAt))} ago`;
  const streak = failureStreak(task);
  // The streak without its separator, so it can stand alone once the count is gone.
  const streakText = streak === 0 ? "" : `${String(streak)} failed`;
  const failed = streakText === "" ? "" : ` · ${streakText}`;
  // A turn pi is retrying is the loudest thing the row can say about right now: a
  // fire that spent three attempts on a busy provider is not an ordinary slow one
  // (ticket #47). Only prompt loops wake a model, so only they can be retrying.
  const retry = task.kind === "prompt-loop" ? openRetry(task) : undefined;
  const retrying = retry === undefined ? "" : ` · ${retryText(retry)}`;
  const state = `${elapsed} · ${firesText(task)} fires${failed}${retrying}`;
  const backingOff = streak > 0 ? " (backoff)" : "";
  const next =
    row.untilNextFireMs === undefined
      ? undefined
      : ` · next ${formatDuration(row.untilNextFireMs)}`;
  // The state the ticket asks the row to carry is the streak, the retry and the
  // backoff, so the age gives way first, then the word marking the wait a backoff,
  // then the wait itself, and then the fire count. The streak outlives the count: a
  // row that kept `4 fires` and dropped `2 failed` would make a failing loop read as
  // a working one at the very width a reader is skimming, so it is the last thing to
  // go — and a row too narrow even for it drops the numbers instead of crossing the
  // border (ADR-0015, spec story 10, tickets #34 and #50).
  const fires = `${firesText(task)} fires`;
  const keep = streakText === "" ? fires : streakText;
  const candidates = [
    `${state}${next ?? ""}${backingOff}${age}`,
    `${state}${next ?? ""}${backingOff}`,
    ...(next === undefined ? [] : [`${state}${next}`, state]),
    `${fires}${failed}${retrying}`,
    `${keep}${retrying}`,
    keep,
  ];
  return candidates.find((candidate) => visibleWidth(candidate) <= room) ?? "";
}

function eventLoopNumbers(row: PanelTaskView, now: number, room: number): string {
  const task = row.task;
  if (task.kind !== "event-loop") return "";
  const paramsText = task.params === undefined ? "" : ` ${canonicalWakeParams(task.params)}`;
  const source = `source ${task.trigger.source}${paramsText}`;
  const listening = task.listening ? "listening" : "not listening";
  const elapsed = formatDuration(row.elapsedMs);
  const age = ` · ${formatAge(Math.max(0, now - task.updatedAt))} ago`;
  const streak = failureStreak(task);
  const failed = streak === 0 ? "" : ` · ${String(streak)} failed`;
  const retry = openRetry(task);
  const retrying = retry === undefined ? "" : ` · ${retryText(retry)}`;
  const head = `${source} · ${listening}`;
  // The source and the listen flag are the row's reason to exist; counters and
  // timestamps shed first, and a row too narrow for both words drops the numbers.
  const fires =
    task.maxFires === undefined
      ? String(task.fires)
      : `${String(task.fires)} / ${String(task.maxFires)}`;
  const candidates = [
    `${head} · ${elapsed} · ${fires} fires${failed}${retrying}${age}`,
    `${head} · ${elapsed}${failed}${retrying}`,
    `${head}${failed}${retrying}`,
    head,
    `${listening} · ${source}`,
    source,
    listening,
  ];
  return candidates.find((candidate) => visibleWidth(candidate) <= room) ?? "";
}

export const promptLoopPage: TaskKindPage = {
  kind: "prompt-loop",
  tab: "loops",
  word: "llm",
  // A loop's fires are its records' children, so the loop itself is a root.
  isRoot: () => true,
  exit: () => "",
  // The loop is running and its schedule is fine; the gate is simply closed, so the
  // badge rides beside the status rather than replacing it (ADR-0033).
  badges: (task) =>
    task.kind === "prompt-loop" && (task.consecutiveRefusals ?? 0) > 0 ? ["⏸ guard"] : [],
  numbers: loopNumbers,
  namePrinted: () => true,
  searchWords: (task) =>
    task.kind === "prompt-loop" ? [{ field: "prompt", text: task.prompt }] : [],
  newestFire: (task) => (task.kind === "prompt-loop" ? task.iterations.at(-1)?.fire : undefined),
  input: (panel, data) => {
    const task = panel.detailRow()?.task;
    if (task?.kind === "prompt-loop") handleLoopDetailInput(panel, data, task);
  },
  iterationInput: handleIterationInput,
  read: readPrompt,
  render: renderLoopDetail,
};

export const cmdLoopPage: TaskKindPage = {
  kind: "cmd-loop",
  tab: "loops",
  word: "cmd",
  isRoot: () => true,
  // A command loop carries the code of its newest fire; the fires themselves are
  // rows in its detail (ADR-0015).
  exit: (task) =>
    task.kind === "cmd-loop" && task.lastExitCode !== undefined
      ? `exit ${String(task.lastExitCode)}`
      : "",
  // A raised signal on a command loop: the check has something outstanding (ADR-0018).
  badges: (task) => (task.kind === "cmd-loop" && task.signalRaised === true ? ["⚑ signal"] : []),
  numbers: loopNumbers,
  namePrinted: () => true,
  searchWords: (task) =>
    task.kind === "cmd-loop" ? [{ field: "command", text: task.command }] : [],
  newestFire: (task) => (task.kind === "cmd-loop" ? task.fireHistory.at(-1)?.fire : undefined),
  input: (panel, data) => {
    const task = panel.detailRow()?.task;
    if (task?.kind === "cmd-loop") handleCmdLoopDetailInput(panel, data, task);
  },
  render: renderCommandLoopDetail,
};

export const eventLoopPage: TaskKindPage = {
  kind: "event-loop",
  tab: "loops",
  word: "evt",
  isRoot: () => true,
  exit: () => "",
  badges: (task) =>
    task.kind === "event-loop" && (task.consecutiveRefusals ?? 0) > 0 ? ["⏸ guard"] : [],
  numbers: eventLoopNumbers,
  namePrinted: () => true,
  searchWords: (task) =>
    task.kind === "event-loop" ? [{ field: "prompt", text: task.prompt }] : [],
  newestFire: (task) => (task.kind === "event-loop" ? task.iterations.at(-1)?.fire : undefined),
  input: (panel, data) => {
    const task = panel.detailRow()?.task;
    if (task?.kind !== "event-loop") return;
    if (matchesKey(data, "left")) {
      panel.backToList();
      return;
    }
    if (data === "k") stopSelected(panel);
  },
  read: readEventHistory,
  render: renderEventLoopDetail,
};

function renderEventLoopDetail(panel: PanelView, row: PanelTaskView, width: number): string[] {
  const theme = panel.theme;
  const task = row.task;
  if (task.kind !== "event-loop") return [];
  const colour = STATUS_COLOUR[task.status];
  const history = [...panel.eventHistory].toReversed();
  const groups: string[][] = [
    field(panel, "Status", theme.fg(colour, task.status)),
    field(panel, "Kind", task.kind),
    sessionField(panel, row),
    field(panel, "Runtime", formatDuration(row.elapsedMs)),
    field(panel, "Updated", updatedText(panel, task.updatedAt)),
    field(panel, "Source", task.trigger.source),
    task.params === undefined ? [] : field(panel, "Params", canonicalWakeParams(task.params)),
    field(panel, "Listening", task.listening ? "yes" : "no"),
    field(
      panel,
      "Fires",
      task.maxFires === undefined
        ? String(task.fires)
        : `${String(task.fires)} / ${String(task.maxFires)}`,
    ),
    field(
      panel,
      "Last event",
      task.lastEventAt === undefined ? "—" : formatClockTime(task.lastEventAt),
    ),
    task.guard === undefined ? [] : field(panel, "Guard", guardText(task.guard)),
    task.expiresAt === undefined ? [] : field(panel, "Expires", formatClockTime(task.expiresAt)),
    task.endedAt === undefined ? [] : field(panel, "Ended", formatClockTime(task.endedAt)),
    task.error === undefined ? [] : block(panel, "Error", theme.fg(colour, task.error)),
    promptBlock(panel, task.promptWarning),
    block(panel, "Prompt", task.prompt),
  ];
  const notice = panel.notice === undefined ? 0 : 1;
  const budget = detailRows(panel.renderHeight, 2 + notice, WAKE_HISTORY_DETAIL_ROWS, 3);
  const body = fitFields(panel, groups, budget.fields);
  const sectionLines = Math.max(2, budget.fields + budget.window - body.length);
  const capacity = Math.max(1, sectionLines - 2);
  let shown = Math.min(history.length, WAKE_HISTORY_DETAIL_ROWS, capacity);
  let older = history.length - shown;
  if (older > 0 && capacity >= 2) {
    shown = Math.min(shown, capacity - 1);
    older = history.length - shown;
  }
  body.push("", theme.fg("muted", "History"));
  if (history.length === 0) {
    body.push(theme.fg("muted", "  none"));
  } else {
    if (older > 0 && capacity >= 2) body.push(theme.fg("muted", `  … ${String(older)} older`));
    for (const entry of history.slice(0, shown)) {
      const outcome = entry.outcomes.find((item) => item.loopId === task.id)?.outcome ?? "—";
      body.push(`  ${formatClockTime(entry.at)} ${entry.key} ${outcome}`);
    }
  }
  if (panel.notice !== undefined) body.push(theme.fg("warning", `  ${panel.notice}`));
  return panel.frame(
    `loop: ${task.name}`,
    `${task.id} · ${task.status} · event`,
    body,
    "← list · k stop · alt+q close",
    width,
  );
}

function handleLoopDetailInput(panel: TasksPanel, data: string, task: PromptLoopTask): void {
  if (matchesKey(data, "left")) {
    panel.clearFireCursor();
    panel.clearCallCursor();
    panel.backToList();
    return;
  }
  if (matchesKey(data, "up")) {
    moveIteration(panel, -1, task);
    return;
  }
  if (matchesKey(data, "down")) {
    moveIteration(panel, 1, task);
    return;
  }
  if (matchesKey(data, "pageUp")) {
    moveIteration(panel, -detailWindowRows(panel), task);
    return;
  }
  if (matchesKey(data, "pageDown")) {
    moveIteration(panel, detailWindowRows(panel), task);
    return;
  }
  if (matchesKey(data, "enter") || matchesKey(data, "right")) {
    openIteration(panel);
    return;
  }
  if (data === "k") stopSelected(panel);
}

function handleCmdLoopDetailInput(panel: TasksPanel, data: string, task: CmdLoopTask): void {
  if (matchesKey(data, "left")) {
    panel.clearFireCursor();
    panel.backToList();
    return;
  }
  if (matchesKey(data, "up")) {
    moveFire(panel, -1, task);
    return;
  }
  if (matchesKey(data, "down")) {
    moveFire(panel, 1, task);
    return;
  }
  if (matchesKey(data, "pageUp")) {
    moveFire(panel, -detailWindowRows(panel), task);
    return;
  }
  if (matchesKey(data, "pageDown")) {
    moveFire(panel, detailWindowRows(panel), task);
    return;
  }
  if (matchesKey(data, "enter") || matchesKey(data, "right")) {
    openFire(panel);
    return;
  }
  // On the loop row `k` stops the schedule and cascades to its running fire.
  if (data === "k") stopSelected(panel);
}

function moveFire(panel: TasksPanel, delta: number, task: CmdLoopTask): void {
  const newestFirst = [...task.fireHistory].toReversed();
  if (newestFirst.length === 0) return;
  const selected = panel.currentFire(task);
  const current = newestFirst.findIndex((fire) => fire.fire === selected?.fire);
  const base = current === -1 ? 0 : current;
  const next = Math.min(newestFirst.length - 1, Math.max(0, base + delta));
  const chosen = newestFirst[next];
  if (chosen === undefined) return;
  panel.showFire(chosen.fire, next);
}

function openFire(panel: TasksPanel): void {
  const row = panel.detailRow();
  if (row === undefined || row.task.kind !== "cmd-loop") return;
  const fire = panel.currentFire(row.task);
  if (fire === undefined) {
    panel.notify("No fire to open yet — this loop has not fired.");
    return;
  }
  if (fire.taskId === undefined) {
    panel.notify(
      fire.outcome === "skipped"
        ? `fire #${String(fire.fire)} was skipped: the previous fire was still running.`
        : `fire #${String(fire.fire)} left no process record (${fire.outcome}).`,
    );
    return;
  }
  panel.openProcessPage(fire.taskId, fire.fire);
}

function handleIterationInput(panel: TasksPanel, data: string): void {
  if (matchesKey(data, "left")) {
    panel.backToLoopPage();
    return;
  }
  if (matchesKey(data, "up")) {
    scrollCalls(panel, -1);
    return;
  }
  if (matchesKey(data, "down")) {
    scrollCalls(panel, 1);
    return;
  }
  if (matchesKey(data, "pageUp")) {
    scrollCalls(panel, -detailWindowRows(panel));
    return;
  }
  if (matchesKey(data, "pageDown")) {
    scrollCalls(panel, detailWindowRows(panel));
    return;
  }
  if (data === "k") stopSelected(panel);
}

function moveIteration(panel: TasksPanel, delta: number, task: PromptLoopTask): void {
  const newestFirst = [...task.iterations].toReversed();
  if (newestFirst.length === 0) return;
  const selected = panel.currentIteration(task);
  const current = newestFirst.findIndex((iteration) => iteration.fire === selected?.fire);
  const base = current === -1 ? 0 : current;
  const next = Math.min(newestFirst.length - 1, Math.max(0, base + delta));
  const chosen = newestFirst[next];
  if (chosen === undefined) return;
  panel.showFire(chosen.fire, next);
}

function openIteration(panel: TasksPanel): void {
  const row = panel.detailRow();
  if (row === undefined || row.task.kind !== "prompt-loop") return;
  const iteration = panel.currentIteration(row.task);
  if (iteration === undefined) {
    panel.notify("No iteration to open yet — this loop has not fired.");
    return;
  }
  panel.openIterationPage(iteration.fire);
}

function scrollCalls(panel: TasksPanel, delta: number): void {
  const row = panel.detailRow();
  if (row === undefined || row.task.kind !== "prompt-loop") return;
  const iteration = panel.currentIteration(row.task);
  if (iteration === undefined) return;
  panel.scrollCalls(delta, iteration.calls.length);
}
