/**
 * pi-pretty-task — background processes and scheduled agent wake-ups for pi.
 *
 * One session hub owns every Task record, whatever its kind. The process store
 * and the loop store share it, so a save from either kind keeps the other kind's
 * records. The extension's pump is the only clock: a timer and the turn
 * boundaries call it, and tests call it with a fake instant.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import {
  createBashTool,
  createPowerShellTool,
  type EventBus,
  type ExtensionAPI,
  type ExtensionUIContext,
} from "@earendil-works/pi-coding-agent";
import { attachUsageSection } from "./prompt/usage-spec.js";
import { publishLoopFired, publishTaskFinished } from "./tasks/base/events.js";
import { fireLabel } from "./tasks/base/format.js";
import { pruneSessions } from "./tasks/base/retention.js";
import type { TaskScope } from "./tasks/base/runtime-state.js";
import {
  readSettings,
  type Settings,
  writeSettingsFile,
  writeTemplateFile,
} from "./tasks/base/settings.js";
import { TaskSessions } from "./tasks/base/task-sessions.js";
import { ChainTasks } from "./tasks/chain/chain-tasks.js";
import { Iterations, retryBudget } from "./tasks/loop/iterations.js";
import { type LoopFire, LoopTasks } from "./tasks/loop/loop-tasks.js";
import { loopTaskTools } from "./tasks/loop/tools.js";
import { WakeDesk } from "./tasks/loop/wake-desk.js";
import {
  type DetachedResult,
  type DetachResult,
  describeDetach,
  ForegroundRunner,
} from "./tasks/process/foreground.js";
import { ProcessTasks, type ProcessTaskView } from "./tasks/process/process-tasks.js";
import type { RunningProcess, StartProcessOptions } from "./tasks/process/supervisor.js";
import { loadTemplates } from "./tasks/process/templates.js";
import { processTaskTools, type TemplateResolver } from "./tasks/process/tools.js";
import { LOOP_WAKE_CUSTOM_TYPE, renderLoopWake, sendLoopWake } from "./ui/loop-wake.js";
import {
  type DetachedTaskDetails,
  detachedCardRenderer,
  LOOP_SIGNAL_CUSTOM_TYPE,
  type NoticeSender,
  notifyLoopSignal,
  notifyTaskFinished,
  renderLoopSignal,
  renderTaskFinished,
  TASK_DETACHED_ENTRY_TYPE,
  TASK_FINISHED_CUSTOM_TYPE,
} from "./ui/notification.js";
import { publishStatus, registerTasksCommand } from "./ui/tasks-command.js";
import { createTerminalNotifications } from "./ui/terminal-notification.js";

export interface ExtensionOptions {
  /** Clock seam for tests; defaults to `Date.now`. */
  readonly now?: () => number;
  /** Pump period in milliseconds; `0` disables the timer so tests drive the pump. */
  readonly pumpIntervalMs?: number;
  /** The environment the configuration is read from; defaults to `process.env`. */
  readonly env?: NodeJS.ProcessEnv;
  /**
   * Tool calls one Iteration keeps; defaults to ITERATION_CALL_LIMIT. Lowering it
   * is how a test sees a truncated record without a hundred calls.
   */
  readonly iterationCallLimit?: number;
  /** Iterations one Loop keeps; defaults to ITERATION_HISTORY_LIMIT. */
  readonly iterationHistoryLimit?: number;
  /**
   * Grace a stop lets the polite signal have before it forces; defaults to the
   * supervisor's three seconds. A test passes a few milliseconds: the sequence a
   * stop proves — ask, wait, force, confirm the tree is gone — is the same, and
   * three seconds per kill is what made the suite slow (issue #32).
   */
  readonly killGraceMs?: number;
  /** How long a forced kill gets to clear the tree; defaults to the supervisor's five seconds. */
  readonly killConfirmMs?: number;
  /**
   * How often a follow read looks at the output file while it waits for bytes;
   * defaults to 50ms. A test lowers it so a follow answers the moment the bytes
   * land instead of on the next tick of a timer.
   */
  readonly followPollMs?: number;
  /**
   * How long a stop that lost to a surviving tree waits before retrying;
   * defaults to a second.
   */
  readonly survivedRetryMs?: number;
  /**
   * How a spawned command is supervised; absent, a real child is spawned and a
   * real tree is signalled. A test passes a fake so a record is *running* with
   * no process behind it: the running-task cap counts records, so refusing the
   * next start needs no child, and spawning one to prove the refusal made the
   * unit suite wait on process creation instead of the rule (issue #59).
   */
  readonly supervise?: (options: StartProcessOptions) => RunningProcess;
  /** Project root holding `.pi/pretty-task.json`; defaults to `process.cwd()`. */
  readonly projectDir?: string;
  /** Agent settings directory; defaults to `PI_CODING_AGENT_DIR`, then pi's own default. */
  readonly agentDir?: string;
  /**
   * Where the terminal notification bytes go; defaults to stdout, and then only
   * when stdout is a terminal. A test captures the bytes instead of a terminal.
   */
  readonly writeTerminal?: (text: string) => void;
  /**
   * Receives a configuration problem as one line, without the `pi-pretty-task:`
   * prefix. Defaults to stderr: a bad template file must be loud at load and
   * still leave the extension running.
   */
  readonly reportProblem?: (message: string) => void;
}

/** The wired extension, returned so tests can drive its clock explicitly. */
export interface ExtensionController {
  readonly loops: LoopTasks;
  readonly processTasks: ProcessTasks;
  /** The commands still being waited for, and the one seam that lets them go. */
  readonly foreground: ForegroundRunner;
  /** The queues that run process tasks one at a time (ADR-0013). */
  readonly chainTasks: ChainTasks;
  /** The wakes a fire produced that pi has not been given yet (ADR-0009). */
  readonly wakes: WakeDesk;
  /** Handle every loop due at `at` in this extension's loaded sessions. */
  pump(at: number): Promise<LoopFire[]>;
  /**
   * Hand the queued wakes to pi if the agent is idle. The pump enqueues, and
   * `agent_settled`, `session_start` and this call flush; a busy agent keeps
   * its wakes queued until it settles (ADR-0009).
   */
  flushWakes(): Promise<void>;
}

const DEFAULT_PUMP_INTERVAL_MS = 1_000;

/** Recording is bookkeeping: a failure belongs on stderr, never in the session. */
async function recordSafely<T>(work: Promise<T>): Promise<T | undefined> {
  try {
    return await work;
  } catch (error) {
    process.stderr.write(`pi-pretty-task: iteration record failed: ${String(error)}\n`);
    return undefined;
  }
}

/** The session a pi event belongs to, in the shape the stores take. */
function scopeOf(ctx: {
  readonly cwd: string;
  readonly sessionManager: { getSessionId(): string };
}): TaskScope {
  return { cwd: ctx.cwd, sessionId: ctx.sessionManager.getSessionId() };
}

const RELEASE_MESSAGE_TITLE = "Message to send with the release (Esc cancels, blank releases only)";
const STEER_WAIT_MS = 100;
const STEER_POLL_MS = 5;

/**
 * Which of the three kinds of waiting call one key press let go, and what it answered.
 * The split matters for the trace each press leaves: a foreground detach is announced
 * by the runner, which owns the entry, while a blocked call has no runner — the caller
 * of this function draws that card (ADR-0020, ADR-0025).
 *
 * `cancelled` is the editor's Esc: the press leaves no trace, so the caller must not
 * report it as "nothing is waiting".
 */
type LetGoOutcome =
  | { readonly kind: "cancelled" }
  | { readonly kind: "foreground"; readonly result: DetachResult; readonly messageSent: boolean }
  | { readonly kind: "blocked"; readonly result: DetachedResult; readonly messageSent: boolean }
  | { readonly kind: "wait"; readonly ids: readonly string[]; readonly messageSent: boolean };

interface LetGoOptions {
  /** Opens only after the zero/many precheck passes; undefined means Esc. */
  readonly editor?: () => Promise<string | undefined>;
  /** Streaming: the message must be queued before the call is released. */
  readonly sendBeforeRelease?: (text: string) => Promise<void>;
  /** Idle: the call is released first, then the message is queued. */
  readonly sendAfterRelease?: (text: string) => Promise<void>;
}

/**
 * Hand the text to pi as a steer message and wait until pi reports it queued.
 * `pi.sendUserMessage` returns void, so awaiting it is not a barrier: pi accepts the
 * text into the queue asynchronously, and only `hasPendingMessages()` says it arrived.
 * A 100ms ceiling keeps a swallowing input handler from hiding behind a hung release.
 */
async function sendSteer(
  pi: ExtensionAPI,
  ctx: { hasPendingMessages(): boolean },
  text: string,
): Promise<void> {
  if (ctx.hasPendingMessages()) {
    throw new Error("A message is already queued; refusing to mix in another.");
  }
  pi.sendUserMessage(text, { deliverAs: "steer" });
  const deadline = Date.now() + STEER_WAIT_MS;
  while (!ctx.hasPendingMessages()) {
    if (Date.now() >= deadline) {
      throw new Error(
        "The steering message was not delivered within 100ms; the call was not released.",
      );
    }
    await new Promise((resolve) => setTimeout(resolve, STEER_POLL_MS));
  }
}

/**
 * Let exactly one waiting call go: the foreground command, or a call blocked on
 * `wait: true`. Both are counted together because a key press cannot know which
 * kind the user means, and with more than one candidate it acts on none.
 *
 * The editor opens only for a single candidate, and the count is taken again after
 * it closes: a command that ended while the reader typed must not send the message
 * on its way out, and a different sole call may replace the one the reader saw.
 */
async function letOneGo(
  foreground: ForegroundRunner,
  tasks: ProcessTasks,
  options: LetGoOptions = {},
): Promise<LetGoOutcome> {
  const firstInFront = foreground.live().length;
  const firstWaiting = firstInFront + tasks.blockedCount() + tasks.waitCount();
  if (firstWaiting === 0) {
    return { kind: "foreground", result: { kind: "nothing" }, messageSent: false };
  }
  if (firstWaiting > 1) {
    return {
      kind: "foreground",
      result: { kind: "ambiguous", waiting: firstWaiting },
      messageSent: false,
    };
  }

  const draft = options.editor === undefined ? "" : await options.editor();
  if (draft === undefined) return { kind: "cancelled" };
  const text = draft.trim() === "" ? undefined : draft;

  const inFront = foreground.live().length;
  const waiting = inFront + tasks.blockedCount() + tasks.waitCount();
  if (waiting === 0) {
    return { kind: "foreground", result: { kind: "nothing" }, messageSent: false };
  }
  if (waiting > 1) {
    return {
      kind: "foreground",
      result: { kind: "ambiguous", waiting },
      messageSent: false,
    };
  }

  let messageSent = false;
  if (text !== undefined && options.sendBeforeRelease !== undefined) {
    await options.sendBeforeRelease(text);
    messageSent = true;
  }

  if (inFront === 1) {
    const result = await foreground.detachOnlyOne();
    if (text !== undefined && options.sendAfterRelease !== undefined) {
      await options.sendAfterRelease(text);
      messageSent = true;
    }
    return { kind: "foreground", result, messageSent };
  }

  const released = tasks.releaseBlocked();
  if (released.kind === "released") {
    // The receipt a foreground detach gets, because this is the same event from the
    // reader's side: the call stops waiting and the record keeps running.
    const result: DetachedResult = {
      kind: "detached",
      taskId: released.taskId,
      trigger: "shortcut",
      afterSeconds: released.afterSeconds,
    };
    if (text !== undefined && options.sendAfterRelease !== undefined) {
      await options.sendAfterRelease(text);
      messageSent = true;
    }
    return { kind: "blocked", result, messageSent };
  }
  if (released.kind === "ambiguous") {
    return { kind: "foreground", result: { kind: "nothing" }, messageSent };
  }

  const releasedWait = tasks.releaseWait();
  if (releasedWait.kind !== "released") {
    return { kind: "foreground", result: { kind: "nothing" }, messageSent };
  }
  if (text !== undefined && options.sendAfterRelease !== undefined) {
    await options.sendAfterRelease(text);
    messageSent = true;
  }
  return { kind: "wait", ids: releasedWait.ids, messageSent };
}

/** Build the stores, tools, renderers and pump; shared by production and tests. */
export function createExtension(
  pi: ExtensionAPI,
  options: ExtensionOptions = {},
): ExtensionController {
  // Configuration is read first, before anything is registered: a value that is
  // not usable has to fail the load with a message that names the key, because a
  // limit that silently becomes `NaN` would end every task on its first byte.
  const readCurrentSettings = (projectDir?: string): Settings =>
    readSettings({
      env: options.env,
      projectDir: options.projectDir ?? projectDir,
      agentDir: options.agentDir,
    });
  let settings = readCurrentSettings();
  // The keys are captured once, not read from `settings` afterwards: a registration
  // cannot be undone, so every surface of this load names the key this load bound,
  // and a value saved in the panel takes effect on `/reload` (ADR-0037).
  const shortcuts = settings.shortcuts;
  // Templates are configuration too, but a bad file only costs that file's
  // names: say what is wrong, keep the extension loaded, and let the other file
  // still supply templates.
  const templates = loadTemplates(settings.templatePaths);
  const reportProblem =
    options.reportProblem ??
    ((message: string) => {
      process.stderr.write(`pi-pretty-task: ${message}\n`);
    });
  for (const problem of templates.problems) reportProblem(problem);

  /**
   * Templates are configuration a call picks up without `/reload` (ADR-0029
   * revision): the registered description keeps the load-time snapshot so the
   * prompt prefix stays byte-identical, and every call resolves the files as they
   * are now. A file that turned unreadable falls back to that snapshot and is
   * reported once — a broken edit must not take the tool away.
   */
  const reportedTemplateProblems = new Set(templates.problems);
  const noteTemplateProblem = (problem: string): void => {
    if (reportedTemplateProblems.has(problem)) return;
    reportedTemplateProblems.add(problem);
    reportProblem(problem);
  };
  const resolveTemplates: TemplateResolver = (cwd) => {
    try {
      const current = loadTemplates(readCurrentSettings(cwd).templatePaths);
      for (const problem of current.problems) noteTemplateProblem(problem);
      return current.templates;
    } catch (error) {
      noteTemplateProblem(error instanceof Error ? error.message : String(error));
      return templates.templates;
    }
  };

  /**
   * Whether this instance still owns a session. pi invalidates a whole extension
   * instance when the session is replaced or reloaded — `/reload`, `newSession`,
   * `fork`, `switchSession` — and every `pi.*` call from the old instance throws
   * afterwards. A process task outlives the instance that started it, so its
   * ending still reaches `onFinish` below; unguarded, that late `sendMessage` was
   * an unhandled rejection, and pi ends the whole process on one of those.
   */
  let live = true;

  /**
   * The session's message slot: every notice steers, and is displayed, whatever
   * it reports — a notice that reports an ending must not queue behind a turn the
   * way a loop wake may (ADR-0021). Once the session is gone the notice is
   * dropped in silence: the record on disk is the truth and the replacement
   * instance's panel shows the ending, so a stderr line would only narrate the
   * reload the user asked for.
   */
  const sendNotice: NoticeSender = (notice) => {
    if (!live) return;
    pi.sendMessage({ ...notice, display: true }, { deliverAs: "steer", triggerTurn: true });
  };

  /** A notice that could not be delivered is a stderr line, never an ended pi. */
  const reportNoticeFailure = (error: unknown): void => {
    reportProblem(
      `session notice failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  };

  /**
   * The shared bus, guarded by the same fact: `pi.events.emit` from an invalidated
   * instance throws, and a task's ending is exactly the announcement that lands
   * late — the process outlives the instance that started it. The record on disk is
   * the truth either way, so the event is dropped rather than narrated.
   */
  const events: EventBus = {
    emit: (channel, payload) => {
      if (!live) return;
      pi.events.emit(channel, payload);
    },
    on: (channel, handler) => pi.events.on(channel, handler),
  };
  const now = options.now ?? Date.now;
  // Retention is housekeeping, not a task: a sweep that cannot judge or remove
  // one session keeps it, says why, and leaves the session start to finish.
  const pruneOldSessions = async (scope: TaskScope): Promise<void> => {
    try {
      await pruneSessions({
        scope,
        retentionDays: settings.retentionDays,
        now,
        report: reportProblem,
      });
    } catch (error) {
      reportProblem(
        `retention sweep failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  };
  const sessions = new TaskSessions({ now });
  const iterations = new Iterations({
    sessions,
    now,
    callLimit: options.iterationCallLimit,
    historyLimit: options.iterationHistoryLimit,
  });
  // Wakes wait in the desk until the agent is idle: pi's own follow-up queue
  // cannot be recalled, so sending one mid-turn would survive a
  // `pretty_task_loop_update` (ADR-0009).
  const wakes = new WakeDesk({
    iterations,
    send: (fire) => sendLoopWake(pi, fire),
    onChange: () => publishStatusLine(),
  });
  const loops = new LoopTasks({
    sessions,
    now,
    onFire: async (fire) => {
      // The iteration opens pending, before the wake can be delivered, so even a
      // turn that ends before its first tool call leaves a record; it binds to
      // the wake's own turn in `flushWakes`. Awaited: the fire is on disk before
      // the wake can be sent or the loop cancelled.
      await recordSafely(iterations.open(fire));
      // Published once the iteration is on disk, so a listener that loads the
      // loop finds the fire it was told about (issue #23).
      publishLoopFired(events, {
        kind: "prompt-loop",
        id: fire.task.id,
        name: fire.task.name,
        fire: fire.fire,
        at: fire.at,
        iteration: { fire: fire.fire, startedAt: fire.at },
      });
      wakes.record(fire);
      // A fire changes a loop's countdown, and its status line entry.
      publishStatusLine();
    },
    onCommandFire: async (fire) => {
      // A fire is an ordinary process task carrying its loop id and fire number
      // (ADR-0014), started by the same path `pretty_task_bg_run` uses — never a second spawn.
      const child = await processTasks.start({
        cwd: fire.scope.cwd,
        sessionId: fire.scope.sessionId,
        command: fire.task.command,
        // The human alias of ADR-0016 is rendered here; the fire's id stays opaque.
        name: `${fire.task.name} ${fireLabel(fire.fire)}`,
        ...(fire.task.cwd === undefined ? {} : { workingDirectory: fire.task.cwd }),
        ...(fire.task.env === undefined ? {} : { env: fire.task.env }),
        parentId: fire.task.id,
        fire: fire.fire,
      });
      // The child record is on disk — `start` persisted it — so the fire is
      // announced with the task a listener can load (issue #23).
      publishLoopFired(events, {
        kind: "cmd-loop",
        id: fire.task.id,
        name: fire.task.name,
        fire: fire.fire,
        at: fire.at,
        taskId: child.id,
      });
      publishStatusLine();
      return { taskId: child.id };
    },
    onCancel: async (taskId) => {
      // The loop stopped while its wake waited: the wake must never reach pi, and
      // the pending iteration must not claim a turn that will not happen.
      for (const fire of wakes.cancel(taskId)) await recordSafely(iterations.drop(fire));
      // A command loop that stops must not leave a fire running: its process is
      // killed through the same polite-then-force path as `pretty_task_bg_kill` (ADR-0014).
      await processTasks.stopChildren(taskId, { reason: "user" });
      publishStatusLine();
    },
  });
  // Where a task's ending reaches the terminal (issue #15). The gate is a UI this
  // session actually has: a headless run writes nothing, and a session that has
  // shut down must not write into a terminal it no longer owns.
  let uiAttached = false;
  const terminal = createTerminalNotifications({
    enabled: settings.notify,
    attached: () => uiAttached,
    write: options.writeTerminal,
  });
  const processTasks = new ProcessTasks({
    sessions,
    now,
    outputCapBytes: settings.outputCapBytes,
    maxRunningTasks: settings.maxRunningTasks,
    shellPolicy: settings.shellPolicy,
    // The waits a stop and a follow spend are knobs, not policy: the tests lower
    // them and prove the same sequence without the wall clock (issue #32).
    killGraceMs: options.killGraceMs,
    killConfirmMs: options.killConfirmMs,
    followPollMs: options.followPollMs,
    survivedRetryMs: options.survivedRetryMs,
    supervise: options.supervise,
    // The store does not await the announcement; a notice outlives the task.
    onFinish: (view) => {
      // Published first, and only here: the store awaited the write before
      // calling this, so a listener reading the record finds the ending (issue
      // #23). A fire's child task is a task too, and ends the same way.
      publishTaskFinished(events, view);
      if (view.task.parentId === undefined) {
        void notifyTaskFinished(sendNotice, view).catch(reportNoticeFailure);
      } else if (view.task.fire === undefined) {
        // A chain's step ended: the queue reads the step's own record and starts the
        // next one, or fails the chain and skips what was left (ADR-0013). The step
        // itself stays silent; the chain speaks for it when the queue ends.
        void chainTasks.advance(view).catch((error: unknown) => {
          process.stderr.write(`pi-pretty-task: chain advance failed: ${String(error)}\n`);
        });
      } else {
        // A fire ended: its outcome lands on the owning loop, and only a failed
        // fire may speak (ADR-0014) — a healthy fire adds nothing to the transcript.
        void finishFire(view).catch((error: unknown) => {
          process.stderr.write(`pi-pretty-task: fire record failed: ${String(error)}\n`);
        });
      }
      // The terminal is told about every ending, fire or not: it is not a transcript.
      terminal.finished(view.task.name, view.task.status);
      // A finished task changes the count, so the line is refreshed with it.
      publishStatusLine();
    },
  });

  // A foreground run is not a task yet: the handle exists so that a key press or
  // the configured deadline can end the wait without restarting anything
  // (ADR-0020). With the timeout off, the shortcut is the only trigger.
  const foreground = new ForegroundRunner({
    tasks: processTasks,
    detachAfterMs: settings.foregroundTimeoutMs,
    release: shortcuts.release,
    now,
    // One card per detach, whichever trigger caused it. A card rather than a notice:
    // the model already has these facts in the tool result, so the entry keeps them
    // out of its context while still being there after a reload. The status line is
    // repainted at once, because the handed-over record is what the user now follows.
    onDetached: (detached) => {
      if (!live) return;
      pi.appendEntry<DetachedTaskDetails>(TASK_DETACHED_ENTRY_TYPE, {
        id: detached.taskId,
        trigger: detached.trigger,
        afterSeconds: detached.afterSeconds,
      });
      publishStatusLine();
    },
  });

  /**
   * The queues that run process tasks in order (ADR-0013). A step is an ordinary
   * task, so the process store reports every step end here; the chain reads the
   * step's own record — never a copy — and starts the next one.
   */
  const chainTasks = new ChainTasks({
    sessions,
    now,
    processes: () => processTasks,
    onFinish: (view) => {
      // A chain's ending is coarser than its steps': the steps already had theirs,
      // and the queue adds one line when the whole run is over.
      terminal.finished(view.task.name, view.task.status);
      publishStatusLine();
    },
  });
  /**
   * Close one fire on its loop. The child record is the truth for exit code,
   * duration and bytes; the loop keeps the history row and the failure backoff.
   */
  async function finishFire(view: ProcessTaskView): Promise<void> {
    const { parentId, fire } = view.task;
    if (parentId === undefined || fire === undefined) return;
    const completed = await loops.completeFire({
      parentId,
      taskId: view.task.id,
      fire,
      status: view.task.status,
      exitCode: view.task.exitCode,
      outputPath: view.task.outputPath,
      outputBytes: view.task.outputBytes,
      durationMs: view.elapsedMs,
      killReason: view.task.killReason,
      error: view.task.error,
      endedAt: view.task.endedAt,
    });
    if (completed === undefined) return;
    if (completed.signalled) {
      // A signal is the check speaking, not the loop breaking: it wakes once per
      // raised condition, its schedule is untouched, and a repeat stays silent
      // (ADR-0018). No failure vocabulary, so it never borrows the finish notice.
      if (!completed.raised) return;
      await notifyLoopSignal(sendNotice, {
        id: completed.loop.id,
        name: completed.loop.name,
        command: completed.loop.command,
        fire: completed.fire.fire,
        exitCode: completed.fire.exitCode,
        durationMs: completed.fire.durationMs ?? view.elapsedMs,
        endedAt: completed.fire.endedAt ?? now(),
        outputPath: view.task.outputPath,
      }).catch(reportNoticeFailure);
      return;
    }
    if (!completed.failed) return;
    if (completed.loop.wakeOnFailure === false) return;
    // The child is already named `loop #N`, which is the alias the notice shows.
    await notifyTaskFinished(sendNotice, view).catch(reportNoticeFailure);
  }
  for (const tool of processTaskTools(processTasks, chainTasks, resolveTemplates, {
    // The same minute the front is closed for: a `wait: true` call holds the turn
    // open exactly the way a foreground command and `pretty_task_bg_wait` do (ADR-0026).
    blockingRefusal: () => foreground.window.refusal(),
    shortcuts,
  }))
    pi.registerTool(tool);
  for (const tool of loopTaskTools(loops)) pi.registerTool(tool);
  pi.registerMessageRenderer(TASK_FINISHED_CUSTOM_TYPE, renderTaskFinished);
  pi.registerMessageRenderer(LOOP_SIGNAL_CUSTOM_TYPE, renderLoopSignal);
  pi.registerMessageRenderer(LOOP_WAKE_CUSTOM_TYPE, renderLoopWake);
  pi.registerEntryRenderer(TASK_DETACHED_ENTRY_TYPE, detachedCardRenderer(shortcuts.release));
  registerTasksCommand(
    pi,
    processTasks,
    loops,
    chainTasks,
    () => foreground.live().length,
    () => processTasks.blockedCount(),
    {
      settings: (cwd) => {
        settings = readCurrentSettings(cwd);
        return settings;
      },
      updateSettings: async (cwd, targetScope, patch) => {
        const before = readCurrentSettings(cwd);
        const filePath =
          targetScope === "project"
            ? before.templatePaths.projectFile
            : before.templatePaths.agentFile;
        await writeSettingsFile(filePath, patch, { platform: before.platform });
        settings = readCurrentSettings(cwd);
        processTasks.updateSettings({
          outputCapBytes: settings.outputCapBytes,
          maxRunningTasks: settings.maxRunningTasks,
          shellPolicy: settings.shellPolicy,
        });
        foreground.setDetachAfterMs(settings.foregroundTimeoutMs);
        terminal.setEnabled(settings.notify);
        return settings;
      },
      templates: (cwd) => loadTemplates(readCurrentSettings(cwd).templatePaths),
      updateTemplates: async (cwd, targetScope, patch) => {
        const before = readCurrentSettings(cwd);
        const filePath =
          targetScope === "project"
            ? before.templatePaths.projectFile
            : before.templatePaths.agentFile;
        await writeTemplateFile(filePath, patch, { platform: before.platform });
        return loadTemplates(readCurrentSettings(cwd).templatePaths);
      },
    },
    shortcuts,
  );

  // The takeover is opt-in and covers only what this extension spawns: a tool it
  // does not own has its own process elsewhere, and nothing here can reach it.
  // What it does reach is the bash tool and the `!` commands — both run on
  // `BashOperations` (ADR-0020). The powershell tool has no such route: pi's own
  // PowerShell operations run it, foreground only, with no task handoff; it is
  // registered here so a Windows session has it without a `defaultTools` entry.
  if (settings.adoptForeground) {
    const operations = foreground.operations();
    // The tool's own cwd comes from the call's context; this one is only the
    // fallback for a caller that has none.
    pi.registerTool(createBashTool(process.cwd(), { operations }));
    if (process.platform === "win32") {
      pi.registerTool(createPowerShellTool(process.cwd()));
    }
    pi.on("user_bash", () => ({ operations }));
  }

  // The shortcut serves three waiting calls: the foreground command, a `wait: true`
  // run (which has nothing to do with `BashOperations`, so this key is registered
  // whether adoption is on or off), and a running `pretty_task_bg_wait`. With several
  // candidates it acts on none and says so — the rule ADR-0020 set, now counting
  // them together.
  let releaseEditorOpen = false;
  pi.registerShortcut(shortcuts.release.keyId, {
    description:
      "Let exactly one waiting command go: the foreground command, a blocked call, or a running wait",
    handler: async (ctx) => {
      if (releaseEditorOpen) return;
      releaseEditorOpen = true;
      try {
        const send = (text: string): Promise<void> => sendSteer(pi, ctx, text);
        const idle = ctx.isIdle();
        const outcome = await letOneGo(foreground, processTasks, {
          editor: () => ctx.ui.editor(RELEASE_MESSAGE_TITLE),
          ...(idle ? { sendAfterRelease: send } : { sendBeforeRelease: send }),
        });
        if (outcome.kind === "cancelled") return;
        if (outcome.kind === "blocked") {
          // Releasing a blocked call frees the front exactly like a detach does, so it
          // closes the same minute: the next `wait: true` call is refused with the
          // reminder instead of rebuilding the situation (ADR-0026).
          foreground.window.note(outcome.result);
          // A blocked call has no runner to announce it, so the press draws the card
          // here. Without it the press would leave nothing the user can see: the tool
          // result goes to the model, and the record it released looks like any other.
          if (live) {
            pi.appendEntry<DetachedTaskDetails>(TASK_DETACHED_ENTRY_TYPE, {
              id: outcome.result.taskId,
              trigger: outcome.result.trigger,
              afterSeconds: outcome.result.afterSeconds,
            });
            publishStatusLine();
          }
          return;
        }
        if (outcome.kind === "wait") {
          ctx.ui.notify(
            `Let the wait for ${outcome.ids.join(", ")} go; the task${outcome.ids.length === 1 ? " is" : "s are"} still running.`,
            "info",
          );
          return;
        }
        // A successful foreground detach announces itself from the runner, so this press
        // only reports what could not happen; two toasts for one press read as two events,
        // and the runner's line is the one that also reaches a deadline.
        if (outcome.messageSent && outcome.result.kind === "nothing") {
          ctx.ui.notify(
            "The message was sent, but the call ended before it could be released.",
            "info",
          );
          return;
        }
        if (outcome.result.kind !== "detached") {
          ctx.ui.notify(describeDetach(outcome.result), "warning");
        }
      } finally {
        releaseEditorOpen = false;
      }
    },
  });

  // The status line is the panel's lasting trace (ADR-0003): it has to exist
  // before anyone opens `/tasks`, and it has to follow the tasks it counts.
  let statusUi: ExtensionUIContext | undefined;
  let statusScope: TaskScope | undefined;
  const publishStatusLine = (): void => {
    const ui = statusUi;
    const scope = statusScope;
    if (ui === undefined || scope === undefined) return;
    void publishStatus(ui, processTasks, loops, chainTasks, scope, shortcuts);
  };
  /**
   * Adopt the UI of whatever event is running. `session_start` is the normal way
   * in, but an extension loaded mid-session (`/reload`) never sees it, and the
   * footer would then stay empty for the rest of the session.
   */
  const remember = async (ctx: {
    readonly cwd: string;
    readonly sessionManager: { getSessionId(): string };
    readonly ui: ExtensionUIContext;
    /** pi says whether this mode has a UI at all; a tool call's context may omit it. */
    readonly hasUI?: boolean;
  }): Promise<void> => {
    const fresh = statusUi === undefined;
    const scope = scopeOf(ctx);
    statusUi = ctx.ui;
    statusScope = scope;
    // A run starts inside a tool call, which carries no session of its own.
    foreground.setScope(scope);
    uiAttached = ctx.hasUI === true;
    if (fresh) await publishStatus(ctx.ui, processTasks, loops, chainTasks, scope, shortcuts);
  };

  const interval = options.pumpIntervalMs ?? DEFAULT_PUMP_INTERVAL_MS;
  let timer: ReturnType<typeof setInterval> | undefined;

  // A timer failure must not become an unhandled rejection that kills pi.
  const pumpSafely = async (): Promise<void> => {
    try {
      await loops.pump(now());
      // A reload can land while the pump awaited the store. The wakes and the
      // line belong to the session pi has taken away, so they are left to the
      // instance that replaced this one instead of draining into the old one.
      if (!live) return;
      await wakes.flush();
      // The countdown is part of the line, so every tick repaints it.
      publishStatusLine();
    } catch (error) {
      process.stderr.write(`pi-pretty-task: loop pump failed: ${String(error)}\n`);
    }
  };

  const startTimer = (): void => {
    if (interval <= 0 || timer !== undefined) return;
    timer = setInterval(() => {
      void pumpSafely();
    }, interval);
  };
  const stopTimer = (): void => {
    if (timer === undefined) return;
    clearInterval(timer);
    timer = undefined;
  };

  startTimer();

  // The usage spec is a system-prompt section, not a tool guideline: it is one
  // block per tool and pi diffs sections against what the model already has, so
  // the text is paid once and the cached prefix survives (ADR-0032). `sections`
  // is written in place, never rebuilt, so the section cannot move in the prompt.
  // The handler is registered once per load, which is what makes `/reload` and a
  // new session inject it again.
  pi.on("before_agent_start", async (event) => {
    attachUsageSection(event.systemPromptOptions);
  });
  pi.on("session_start", async (_event, ctx) => {
    const scope = { cwd: ctx.cwd, sessionId: ctx.sessionManager.getSessionId() };
    await loops.attach(scope);
    statusUi = ctx.ui;
    statusScope = scope;
    foreground.setScope(scope);
    uiAttached = ctx.hasUI;
    // The line exists before the panel is ever opened; `/tasks` only refreshes it,
    // so the first paint is awaited rather than left to race the session start.
    await publishStatus(ctx.ui, processTasks, loops, chainTasks, scope, shortcuts);
    // Old sessions are reclaimed here, once per session start and never on a
    // timer: a sweep only runs where its cost can be waited out, and a process
    // that stays up for days never deletes history a user is still reading.
    await pruneOldSessions(scope);
    startTimer();
    // A fresh session has no run in flight, so a wake left queued by the last one
    // may go out now.
    await wakes.settled();
  });
  // A turn is running: a fire recorded now waits for `agent_settled`, because pi
  // queues a `followUp` and cannot take it back (ADR-0009).
  pi.on("agent_start", async (_event, ctx) => {
    await remember(ctx);
    wakes.busy();
  });
  // One pump on a turn boundary covers the case where the timer was delayed by
  // a long turn; a loop that became due during the turn wakes right after it.
  pi.on("turn_end", async (_event, ctx) => {
    await remember(ctx);
    await pumpSafely();
  });
  // The tool events are the only description of the turn a fire woke. Starts are
  // recorded into the newest open iteration of the session, ends are paired by
  // tool call id — parallel calls start in source order and finish in completion
  // order, so position can never be the pairing key (ADR-0002).
  pi.on("tool_execution_start", async (event, ctx) => {
    await recordSafely(iterations.recordStart(scopeOf(ctx), event));
  });
  pi.on("tool_execution_end", async (event, ctx) => {
    await recordSafely(iterations.recordEnd(scopeOf(ctx), event));
  });
  // A provider retry has no event of its own: pi 1.5.2 keeps `auto_retry_start` and
  // `auto_retry_end` to its own listeners, and `ExtensionAPI.on` has no retry event
  // to subscribe to. So the attempt is counted from the assistant message that
  // ended with an error, and the attempt after it clears the count (ticket #47).
  pi.on("message_end", async (event, ctx) => {
    const message = event.message;
    await recordSafely(
      iterations.recordAttempt(scopeOf(ctx), {
        role: message.role,
        ...(message.role === "assistant"
          ? { stopReason: message.stopReason, errorMessage: message.errorMessage }
          : {}),
        maxAttempts: retryBudget(pi.getSettings()),
      }),
    );
  });
  // `agent_settled` is the end of the turn: no retry, compaction or queued
  // continuation will run after it, so the iteration can close. The settle runs
  // first, then the wakes this turn was blocking go out — a wake never shares a
  // settle with the turn before it, and its own events open the next run.
  pi.on("agent_settled", async (event, ctx) => {
    await remember(ctx);
    // The turn's outcome reaches every loop that fired it (ticket #46), so a fire the
    // provider gave up on is counted before the next wake can fire. One turn can be
    // several loops' fire, which is why the settle reports one result per loop.
    const turns = await recordSafely(iterations.settle(scopeOf(ctx), event.aborted));
    await recordSafely(loops.completeTurns(scopeOf(ctx), turns ?? []));
    await wakes.settled();
  });
  pi.on("session_shutdown", () => {
    // Let the commands still in front go while the store is still open: a run left
    // here unrecorded outlives the extension as a tree with no id to look up (ADR-0020).
    // Nothing below may reach pi again: this is cleanup of what this instance
    // still owns, not a session call.
    live = false;
    void foreground.releaseAll();
    stopTimer();
    statusUi = undefined;
    statusScope = undefined;
    uiAttached = false;
  });

  return {
    loops,
    processTasks,
    foreground,
    chainTasks,
    wakes,
    // A pump that lands while the agent is idle delivers in the same call, so a
    // test or an idle timer sees the wake; while busy it only queues.
    pump: async (at) => {
      const fires = await loops.pump(at);
      await wakes.flush();
      return fires;
    },
    flushWakes: () => wakes.flush(),
  };
}

/** Extension entry: register this package's tools and commands on the running pi. */
export default function extension(pi: ExtensionAPI, env: NodeJS.ProcessEnv = process.env): void {
  createExtension(pi, { env });
}
