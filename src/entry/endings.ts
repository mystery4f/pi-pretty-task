/**
 * What one process task's ending means to this load (ticket #72): the notice, the
 * chain that steps on, the fire that lands on its loop, the terminal and the status
 * line, in the order they must happen. The composition root constructs the options
 * once and hands every ending over; it reads no ending of its own, so a rule about
 * which ending speaks lives here rather than in the file that must stay boring.
 *
 * The store does not await an ending: a notice outlives the task. A reload rebinds
 * the store's seam to the load that arrives, so an ending decided after the handover
 * speaks through the load that is going to stay (ADR-0046).
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import type { EventBus } from "@earendil-works/pi-coding-agent";
import { publishTaskFinished } from "../tasks/base/events.js";
import type { TaskStatus } from "../tasks/base/task.js";
import type { ChainTasks } from "../tasks/chain/chain-tasks.js";
import type { FireResult, LoopTasks } from "../tasks/loop/loop-tasks.js";
import type { ProcessTaskView } from "../tasks/process/process-tasks.js";
import { type NoticeSender, notifyLoopSignal, notifyTaskFinished } from "../ui/notification.js";

/** What a terminal hears about an ending; a finished task is not a transcript. */
export interface TerminalSink {
  finished(name: string, status: TaskStatus): void;
}

export interface EndingDispatchOptions {
  readonly events: EventBus;
  readonly chains: ChainTasks;
  readonly loops: LoopTasks;
  readonly notice: NoticeSender;
  readonly terminal: TerminalSink;
  readonly statusLine: () => void;
  /** Where a problem goes when nothing could be announced; stderr by default. */
  readonly report: (message: string) => void;
  readonly now: () => number;
}

/**
 * Everything a fire's child reports, in the one shape the loop's history keeps
 * (ticket #74). The mapping is stated here, next to the dispatch that calls it, so a
 * new field of an ending is declared once and copied nowhere; the panel reads it off
 * the record like any other field.
 */
export function fireResultOf(view: ProcessTaskView): FireResult | undefined {
  const { parentId, fire } = view.task;
  if (parentId === undefined || fire === undefined) return undefined;
  return {
    parentId,
    taskId: view.task.id,
    fire,
    status: view.task.status,
    outputPath: view.task.outputPath,
    killReason: view.task.killReason,
    ending: {
      exitCode: view.task.exitCode,
      outputBytes: view.task.outputBytes,
      durationMs: view.elapsedMs,
      error: view.task.error,
      endedAt: view.task.endedAt,
    },
  };
}

/** Hand one ending over: the three effects in order, then the two surfaces. */
export function dispatchEnding(
  options: EndingDispatchOptions,
  view: ProcessTaskView,
  awaited: boolean,
): void {
  // Published first, and only here: the store awaited the write before calling
  // this, so a listener reading the record finds the ending (issue #23). A fire's
  // child task is a task too, and ends the same way.
  publishTaskFinished(options.events, view);
  if (view.task.parentId === undefined) {
    // A blocking call's own answer already carries the ending: waking the model
    // again would repeat what it just read (ADR-0027).
    // A detach task ends because the reload asked it to: the session that asked
    // is gone, so there is no one to tell (ticket #70).
    if (!awaited && view.task.killReason !== "shutdown") {
      void notifyTaskFinished(options.notice, view).catch((error: unknown) =>
        options.report(noticeFailure(error)),
      );
    }
  } else if (view.task.fire === undefined) {
    // A chain's step ended: the queue reads the step's own record and starts the
    // next one, or fails the chain and skips what was left (ADR-0013). The step
    // itself stays silent; the chain speaks for it when the queue ends.
    void options.chains
      .advance(view)
      .catch((error: unknown) => options.report(`chain advance failed: ${String(error)}`));
  } else {
    // A fire ended: its outcome lands on the owning loop, and only a failed fire
    // may speak (ADR-0014) — a healthy fire adds nothing to the transcript.
    void closeFire(options, view).catch((error: unknown) =>
      options.report(`fire record failed: ${String(error)}`),
    );
  }
  // The terminal is told about every ending, fire or not: it is not a transcript.
  options.terminal.finished(view.task.name, view.task.status);
  // A finished task changes the count, so the line is refreshed with it.
  options.statusLine();
}

/**
 * Close one fire on its loop. The child record is the truth for exit code, duration
 * and bytes; the loop keeps the history row and the failure backoff.
 */
async function closeFire(options: EndingDispatchOptions, view: ProcessTaskView): Promise<void> {
  const result = fireResultOf(view);
  if (result === undefined) return;
  const completed = await options.loops.completeFire(result);
  if (completed === undefined) return;
  if (completed.signalled) {
    // A signal is the check speaking, not the loop breaking: it wakes once per
    // raised condition, its schedule is untouched, and a repeat stays silent
    // (ADR-0018). No failure vocabulary, so it never borrows the finish notice.
    if (!completed.raised) return;
    await notifyLoopSignal(options.notice, {
      id: completed.loop.id,
      name: completed.loop.name,
      command: completed.loop.command,
      fire: completed.fire.fire,
      exitCode: completed.fire.exitCode,
      durationMs: completed.fire.durationMs ?? view.elapsedMs,
      endedAt: completed.fire.endedAt ?? options.now(),
      outputPath: view.task.outputPath,
    }).catch((error: unknown) => options.report(noticeFailure(error)));
    return;
  }
  if (!completed.failed) return;
  if (completed.loop.wakeOnFailure === false) return;
  // The child is already named `loop #N`, which is the alias the notice shows.
  await notifyTaskFinished(options.notice, view).catch((error: unknown) =>
    options.report(noticeFailure(error)),
  );
}

/** The line a failed notice leaves, worded as the load always worded it. */
function noticeFailure(error: unknown): string {
  return `session notice failed: ${error instanceof Error ? error.message : String(error)}`;
}
