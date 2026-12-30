/**
 * Loop tasks: the schedule store, the pump that turns a due schedule into a
 * wake-up or a fire, and the pause/resume/complete/retune/delete transitions.
 *
 * A loop is a {@link PromptLoopTask} or a {@link CmdLoopTask} record like a process
 * task is a {@link ProcessTask}; all of them live in one session record file
 * through {@link TaskSessions}. Nothing here starts a timer. The caller owns the
 * clock and calls {@link LoopTasks.pump} with the instant it wants handled, which
 * is what lets tests push a fake clock.
 *
 * An prompt loop's fire is a wake-up the caller delivers into the session. A cmd
 * loop's fire is a process task started through `onCommandFire`; this file never
 * spawns one, so a fire reuses the one process path instead of a second one. The
 * only thing it does spawn is a guard command, and that is not a task (ADR-0035).
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { resolve } from "node:path";
import type { WakeEvent } from "../../sources/contract.js";
import { normalizeWakeParams } from "../../sources/params.js";
import { endRecord } from "../base/lifecycle.js";
import { loopPromptPath, sessionTaskDirectory, type TaskScope } from "../base/runtime-state.js";
import type {
  CmdLoopTask,
  EventLoopTask,
  FireEnding,
  FireOutcome,
  FireRecord,
  KillReason,
  LoopBase,
  LoopGuard,
  PromptLoopTask,
  TaskStatus,
} from "../base/task.js";
import { FIRE_HISTORY_LIMIT } from "../base/task.js";
import type { AnyTaskSession, OwnedTaskSession, TaskSessions } from "../base/task-sessions.js";
import { startProcess } from "../process/supervisor.js";
import {
  DEFAULT_GUARD_TIMEOUT_SECONDS,
  evaluateGuard,
  type GuardSupervise,
  type GuardVerdict,
  removeGuardOutput,
  withGuardContext,
} from "./guard.js";
import type { TurnOutcome } from "./iteration.js";
import { readPromptText, removePromptText, writePromptText } from "./prompt-file.js";
import type { Recurrence } from "./schedule.js";
import {
  parseDurationMs,
  parseSchedule,
  resolveSchedule,
  type ScheduleProblem,
} from "./schedule.js";
import { appendWakeEventLine, formatWakeEventBlocks, formatWakeEventLine } from "./wake-event.js";

/**
 * A guard argument as it arrives, both shapes' keys optional: validation is what
 * turns it into a {@link LoopGuard}, and a caller that sends both keys is refused
 * rather than silently trimmed to one (ADR-0035).
 */
interface LooseGuard {
  readonly path?: string;
  readonly command?: string;
  readonly notifyExitCodes?: readonly number[];
  readonly timeoutSeconds?: number;
}

/** Either kind of loop record; everything the panel and the tool share is on {@link LoopBase}. */
export type LoopTask = PromptLoopTask | CmdLoopTask | EventLoopTask;

/** One due wake-up; the caller sends its prompt into the session. */
export interface LoopFire {
  readonly task: PromptLoopTask | EventLoopTask;
  /** Epoch ms the pump handled the fire at. */
  readonly at: number;
  /** One-based fire number, already recorded on the task. */
  readonly fire: number;
  /** The session the fire belongs to, so the iteration can be persisted as it opens. */
  readonly session: OwnedTaskSession;
  /**
   * The text this wake carries, read from the loop's prompt file at fire time
   * (ADR-0024). A snapshot: editing the file affects the next fire, never one
   * already queued or running.
   */
  readonly prompt: string;
  /**
   * This fire used the last of `maxFires`, so the loop is already completed.
   * The wake still belongs to the model even though the loop stopped.
   */
  readonly final: boolean;
  /** Present when a wake source caused this fire; absent on a manual probe. */
  readonly wakeEvent?: {
    readonly source: string;
    readonly keys: readonly string[];
    readonly total: number;
  };
}

/** One due cmd-loop fire; the caller starts a process task for it. */
export interface CommandFire {
  readonly task: CmdLoopTask;
  /** Epoch ms the pump handled the fire at. */
  readonly at: number;
  /** One-based fire number, already recorded on the task as running. */
  readonly fire: number;
  readonly session: OwnedTaskSession;
  /** The scope the loop was created in, so the child lands in the same session. */
  readonly scope: TaskScope;
}

/** The ending a process report always carries: both numbers, and the rest when it has them. */
export type ReportedEnding = FireEnding & {
  readonly durationMs: number;
  readonly outputBytes: number;
};

/** What the process runner reports back when a fire's child ends. */
export interface FireResult {
  /** The loop that owns the child. */
  readonly parentId: string;
  readonly taskId: string;
  readonly fire: number;
  readonly status: TaskStatus;
  /** What the child reported, in the shape the history keeps (ticket #74). */
  readonly ending: ReportedEnding;
  /** Where the child wrote its output; a signal's report is read from here. */
  readonly outputPath: string;
  readonly killReason?: KillReason;
}

/** A fire that just got its outcome, for the caller that reports failures. */
export interface CompletedFire {
  readonly loop: CmdLoopTask;
  readonly fire: FireRecord;
  /** Exit code non-zero, killed by the output cap, or never started. */
  readonly failed: boolean;
  /** The exit code was one the loop declared as a signal, so this is not a failure (ADR-0018). */
  readonly signalled: boolean;
  /** True when this signalled fire raised the latch, so the caller wakes exactly once. */
  readonly raised: boolean;
}

/**
 * What one settled turn means for one loop's failure account (ticket #46). A turn
 * can fire more than one loop — every loop that came due while the agent was busy
 * is bound and delivered into the same turn — so a settle reports one of these per
 * loop and the loop that owns each fire is the one that counts it.
 */
export interface IterationResult {
  /** The loop that fired. */
  readonly id: string;
  /** The fire whose turn this is: the newest one the loop had bound. */
  readonly fire: number;
  readonly end: TurnOutcome;
  /** What the provider said, when it gave up and said something. */
  readonly error?: string;
}

export interface CreateLoopInput extends TaskScope {
  /**
   * Raw recurrence text: interval shorthand such as `30s`, `10m`, `2h`, or a
   * five-field cron expression such as `0 9 * * 1-5` read in local time.
   */
  schedule: string;
  /** Text sent into the session on each fire; mutually exclusive with `command`. */
  prompt?: string;
  /**
  /**
   * The gate a prompt loop needs when most fires find nothing worth a turn: a path
   * to wait for, or a command whose exit code decides (ADR-0033, ADR-0035). A refused
   * fire is recorded, does not count as a fire and never wakes the session. Only valid
   * with `prompt`, where a relative path and the command both use this session's
   * directory.
   */
  guard?: LooseGuard;
  /** Shell command run as a background process on each fire; exclusive with `prompt`. */
  command?: string;
  /** Working directory of a command loop; only valid with `command`. */
  workingDirectory?: string;
  /** Extra environment variables of a command loop; only valid with `command`. */
  env?: Record<string, string>;
  /** Send a notice when a fire fails; only valid with `command`. Defaults to on. */
  wakeOnFailure?: boolean;
  /**
   * Exit codes that mean "the check has something to report" rather than "the
   * loop is broken" (ADR-0018); declaring them makes this loop a subscriber that
   * wakes once per raised condition and keeps its schedule. Only valid with
   * `command`.
   */
  notifyExitCodes?: readonly number[];
  name?: string;
  /** Stop after this many fires; omitted means no limit. */
  maxFires?: number;
  /** Stop at this much time after creation, in the same shorthand. */
  expiresIn?: string;
}

/**
 * What one `pretty_task_loop_update` call asks for: a transition, a retune, a new
 * prompt, or any of them together. The retune is applied first, so resuming onto a
 * new schedule is one call.
 */
export interface CreateEventLoopInput extends TaskScope {
  readonly source: string;
  /** Optional non-secret JSON object selecting one source instance (ADR-0059). */
  readonly params?: unknown;
  readonly prompt?: string;
  readonly name?: string;
  readonly guard?: LooseGuard;
  readonly maxFires?: number;
  readonly expiresIn?: string;
  /** Absolute path of the `.autostart.json` that created this loop (ADR-0070); absent by hand. */
  readonly autoStartFile?: string;
}

export interface UpdateLoopInput extends TaskScope {
  readonly id: string;
  /** Transition to apply; omit it to change only the schedule or the prompt. */
  readonly action?: LoopUpdateAction;
  /** New schedule expression; a running loop re-arms from this moment. */
  readonly schedule?: string;
  /**
   * New text for the prompt file every fire reads, replacing what is in it now.
   * The record keeps the creation prompt as its seed (ADR-0024), so refining the
   * wording costs neither the fire count nor a recorded iteration.
   */
  readonly prompt?: string;
  /**
   * New gate for a prompt loop, or `"off"` to remove it (ADR-0033). Either way the
   * refusal streak starts over: a gate that just changed has refused nothing yet.
   */
  readonly guard?: LooseGuard | "off";
}

/**
 * What became of a prompt an update was asked to write. A failure is a fact the
 * caller has to see, not an exception: the file keeps the text it had, and the
 * schedule or transition that travelled with it still applies.
 */
export type PromptWriteResult =
  | { readonly outcome: "written" }
  | { readonly outcome: "failed"; readonly error: string };

/** A loop as the tools and the panel read it. */
export interface LoopTaskView {
  readonly task: LoopTask;
  /** Time left before the next fire; absent while paused or finished. */
  readonly untilNextFireMs?: number;
  /**
   * Where a prompt loop keeps the text it sends, derived from the id rather
   * than stored (ADR-0024). Absent for a cmd loop.
   */
  readonly promptFile?: string;
}

/**
 * {@link LoopTaskView} while it is being assembled. Mutable so `view` can fill it
 * in one place; a field added to the public shape must appear here too, because
 * the type is derived from it rather than restated.
 */
type AssembledView = { -readonly [Field in keyof LoopTaskView]: LoopTaskView[Field] };

/** A transition `pretty_task_loop_update` can apply. A retune travels in `schedule`, not here. */
export type LoopUpdateAction = "pause" | "resume" | "complete" | "rearm" | "clear-signal";

export type LoopUpdateOutcome =
  | "paused"
  | "resumed"
  | "completed"
  /** The schedule changed; `rescheduled` is not a status, the loop keeps its own. */
  | "rescheduled"
  | "already-paused"
  | "already-running"
  | "already-completed"
  | "completed-at-limit"
  | "completed-expired"
  | "failed"
  /** The next fire was realigned onto the schedule; the expression did not change. */
  | "rearmed"
  /** The outstanding signal was dropped without waiting for a healthy round. */
  | "signal-cleared"
  /** A clear-signal request on a loop that was not reporting anything. */
  | "no-signal"
  /** The prompt text was replaced; nothing about the timing or the status changed. */
  | "prompt-updated"
  /** The prompt text could not be written; the file still holds the previous text. */
  | "prompt-write-failed"
  /** A prompt loop was given a gate, or had it replaced (ADR-0033). */
  | "guarded"
  /** A prompt loop's gate was removed. */
  | "unguarded";

export interface LoopUpdateResult {
  readonly view: LoopTaskView;
  readonly outcome: LoopUpdateOutcome;
  /** What became of an update that carried a prompt; absent when it did not. */
  readonly promptWrite?: PromptWriteResult;
}

/** A loop input the user can correct; the message is meant to be shown as-is. */
export class LoopInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LoopInputError";
  }
}

/**
 * The one refusal for a schedule that cannot be resolved, worded once so
 * `pretty_task_loop_create` and `pretty_task_loop_update` cannot drift apart (ADR-0006): name both
 * accepted shapes and one correct example, never guess at what was meant.
 */
function invalidScheduleError(expression: string, problem: ScheduleProblem): LoopInputError {
  const remedy =
    problem === "six-field"
      ? "six fields were given: a cron expression here has five (minute, hour, day of month, month, day of week) and no seconds column — for second-level timing use the interval shorthand such as 30s, 10m or 2h; for a calendar schedule drop the seconds field, for example 0 9 * * 1-5."
      : "use the interval shorthand such as 30s, 10m or 2h, or a five-field cron expression such as 0 9 * * 1-5 (every workday at 09:00).";
  return new LoopInputError(`Invalid schedule "${expression.trim()}": ${remedy}`);
}

/**
 * The text an update will write, or the refusal that leaves the file as it is.
 *
 * Only a prompt loop has a prompt file to replace. Blank text is refused rather
 * than written: a file of nothing but whitespace reads as unreadable, so every
 * fire would quietly fall back to the creation prompt (ADR-0024) — the user would
 * think the wording took while the old text kept being sent.
 */
function replaceablePrompt(task: LoopTask, prompt: string): string {
  if (task.kind === "cmd-loop") {
    throw new LoopInputError(
      `Loop "${task.id}" runs a command, so it has no prompt file to rewrite: only a prompt loop keeps the text it sends on disk.`,
    );
  }
  const text = prompt.trim();
  if (text.length === 0) {
    throw new LoopInputError(
      "Invalid prompt: the text is empty. A prompt file that holds only whitespace counts as unreadable, so every fire would fall back to the loop's creation prompt; give the wording to send, or omit the prompt to keep the text the file holds now.",
    );
  }
  return text;
}

/** Upper bound a guard command's `timeoutSeconds` may ask for (ADR-0035). */
export const MAX_GUARD_TIMEOUT_SECONDS = 600;

/**
 * The gate a create or an update asked for, validated once for both tools
 * (ADR-0033, ADR-0035). The shape is the key that is present, so a caller that
 * sends both keys is naming two gates at once and is refused rather than picked
 * from. A relative path resolves against the session directory at this moment:
 * the record outlives the turn that made it, and a gate resolved later against
 * another directory asks about another file. `remedy` is the sentence the update
 * tool adds about removing a gate, which the create tool has nothing to say about.
 */
function resolveGuard(input: LooseGuard, cwd: string, remedy: string): LoopGuard {
  const hasPath = input.path !== undefined;
  const hasCommand = input.command !== undefined;
  if (hasPath && hasCommand) {
    throw new LoopInputError(
      `Invalid guard: give a path or a command, never both. A path gate waits for one file or directory to exist; a command gate runs one command and wakes the loop when it exits with notifyExitCodes.${remedy}`,
    );
  }

  if (hasPath) {
    const path = (input.path ?? "").trim();
    if (path.length === 0) {
      throw new LoopInputError(
        `Invalid guard path: name the file or directory that must exist for the loop to wake, for example .pi/ready.${remedy}`,
      );
    }
    return { path: resolve(cwd, path) };
  }

  const command = (input.command ?? "").trim();
  if (command.length === 0) {
    throw new LoopInputError(
      `Invalid guard command: give the shell command whose exit code decides whether a fire wakes the session, or use a path gate.${remedy}`,
    );
  }
  const codes = input.notifyExitCodes ?? [];
  const unusable = codes.filter((code) => !Number.isInteger(code) || code < 1 || code > 255);
  if (codes.length === 0 || unusable.length > 0) {
    throw new LoopInputError(
      `Invalid guard notifyExitCodes: use whole exit codes from 1 to 255, for example [1]. Exit 0 means "nothing to do" for a gate, so listing it would wake the model on every fire; omit the option for a path gate.${remedy}`,
    );
  }
  const timeoutSeconds = input.timeoutSeconds;
  if (
    timeoutSeconds !== undefined &&
    (!Number.isInteger(timeoutSeconds) ||
      timeoutSeconds < 1 ||
      timeoutSeconds > MAX_GUARD_TIMEOUT_SECONDS)
  ) {
    throw new LoopInputError(
      `Invalid guard timeoutSeconds ${String(timeoutSeconds)}: use a whole number of seconds from 1 to ${String(MAX_GUARD_TIMEOUT_SECONDS)}; omit it for the ${String(DEFAULT_GUARD_TIMEOUT_SECONDS)}-second default.${remedy}`,
    );
  }
  return {
    command,
    notifyExitCodes: [...codes],
    ...(timeoutSeconds === undefined ? {} : { timeoutSeconds }),
  };
}

/** The session limit from the product scope. Finished loops do not count. */
export const MAX_LOOPS = 50;

/** Same rule and limit as process task names. */
const NAME_LIMIT = 48;

/**
 * A failing loop waits longer every time, so a broken command cannot burn a
 * short schedule all night. Four doublings and one hour is the cap (ADR-0015).
 */
const BACKOFF_DOUBLINGS = 4;
const MAX_BACKOFF_MS = 3_600_000;

/**
 * The shortest gap between one fire and the next. A fire that starts off its
 * slot can otherwise take a boundary that is only seconds away and collide with
 * the slot it just passed (ADR-0018).
 */
export const MIN_FIRE_GAP_MS = 30_000;

/**
 * The next due time, held at least {@link MIN_FIRE_GAP_MS} away from `at`.
 *
 * A fire that starts off its slot — caught up after the pump was away, or
 * pushed aside by a backoff — used to take whichever boundary came next, which
 * can be seconds later. The fire before it is usually still running then, so
 * the following one is recorded as skipped and its observation is lost. An
 * interval keeps its own period: flooring a 10s schedule at 30s would rewrite
 * the cadence, not protect it.
 */
function nextFireBeyondGap(recurrence: Recurrence, at: number): number | null {
  const floor = Math.min(MIN_FIRE_GAP_MS, recurrence.periodMs ?? MIN_FIRE_GAP_MS);
  const earliest = at + floor;
  let candidate = recurrence.nextFire(at);
  while (candidate !== null && candidate < earliest) candidate = recurrence.nextFire(candidate);
  return candidate;
}

export interface LoopTasksOptions {
  readonly sessions: TaskSessions;
  /** Clock seam for tests; defaults to `Date.now`. */
  readonly now?: () => number;
  /**
   * Called once per due fire, after the record with its new count is persisted.
   * Awaited, so the caller's own record of the fire (its iteration) is durable
   * before the pump returns and before any flush can deliver the wake.
   */
  readonly onFire?: (fire: LoopFire) => Promise<void> | void;
  /**
   * Called once per due cmd-loop fire, after the fire is recorded as running and
   * persisted. Returns the id of the process task it started, or nothing when no
   * runner is configured; a throw or a missing id marks the fire failed and backs
   * the schedule off exactly like a non-zero exit.
   */
  readonly onCommandFire?:
    | ((fire: CommandFire) => Promise<{ taskId: string } | undefined>)
    | ((fire: CommandFire) => { taskId: string } | undefined);
  /**
   * Called when a loop stopped before waking the model for a recorded fire: it
   * was paused, completed or deleted while the wake waited. The caller drops
   * that queued wake — pi's follow-up queue cannot be recalled once sent — and
   * stops any child a cmd loop still has running.
   */
  readonly onCancel?: (taskId: string) => Promise<void> | void;
  /**
   * Runs a guard command when a prompt loop declares one (ADR-0035). Tests pass a
   * fake so a gate never spawns anything; production leaves it out and gets the
   * real supervisor.
   */
  readonly supervise?: GuardSupervise;
  /** Called after a loop record is deleted, so an event runtime can release its watch. */
  readonly onLoopDeleted?: (taskId: string) => Promise<void> | void;
}

/** First line of the prompt or command, collapsed and capped, so a loop has a readable name. */
function deriveLoopName(text: string): string {
  const collapsed = (text.split("\n", 1)[0] ?? "").trim().replace(/\s+/g, " ");
  if (collapsed.length === 0) return "loop";
  if (collapsed.length <= NAME_LIMIT) return collapsed;
  return `${collapsed.slice(0, NAME_LIMIT - 1)}…`;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class LoopTasks {
  private readonly sessions: TaskSessions;
  private readonly now: () => number;
  private readonly onFire: ((fire: LoopFire) => Promise<void> | void) | undefined;
  private readonly onCommandFire:
    | ((fire: CommandFire) => Promise<{ taskId: string } | undefined>)
    | ((fire: CommandFire) => { taskId: string } | undefined)
    | undefined;
  private readonly onCancel: ((taskId: string) => Promise<void> | void) | undefined;
  private readonly supervise: GuardSupervise;
  private readonly onLoopDeleted: ((taskId: string) => Promise<void> | void) | undefined;
  /**
   * The scopes this extension owns, keyed by state directory: the session it runs
   * in, plus any scope it wrote to. Only these are pumped. A {@link TaskScope}
   * carries the cwd and session id a fired command's process store is keyed by,
   * which a {@link TaskSession} does not.
   *
   * Looking at another session's loops is a read, and a read never lands here:
   * otherwise a due schedule of a session we merely displayed would fire in this
   * one — waking this session and writing that session's records.
   */
  private readonly owned = new Map<string, TaskScope>();
  /** The pump in flight, so a timer tick and a turn end cannot interleave. */
  private inFlight: Promise<void> | undefined;

  constructor(options: LoopTasksOptions) {
    this.sessions = options.sessions;
    this.now = options.now ?? Date.now;
    this.onFire = options.onFire;
    this.onCommandFire = options.onCommandFire;
    this.onCancel = options.onCancel;
    this.supervise = options.supervise ?? startProcess;
    this.onLoopDeleted = options.onLoopDeleted;
  }

  /**
   * Take ownership of the session at `session_start`, so the pump sees its loops
   * even before the first loop-tool call.
   */
  async attach(scope: TaskScope): Promise<void> {
    this.ownScope(scope);
    await this.sessions.session(scope);
  }

  /**
   * Create an event loop: a prompt the model gets when the named source reports
   * an event. It starts with `listening: false`, so the user must call listen
   * before any event can wake this session (ADR-0056).
   */
  async createEvent(input: CreateEventLoopInput): Promise<LoopTaskView> {
    const source = input.source.trim();
    if (source.length === 0) {
      throw new LoopInputError(
        "Invalid source: name the wake source this loop listens to, for example the id a source file declares.",
      );
    }
    let params: Record<string, unknown> | undefined;
    if (input.params !== undefined) {
      const normalized = normalizeWakeParams(input.params);
      if (!normalized.ok) throw new LoopInputError(`Invalid params: ${normalized.reason}.`);
      params = normalized.params;
    }
    const prompt = input.prompt?.trim() ?? "";
    if (prompt.length === 0) {
      throw new LoopInputError(
        "An event loop needs a prompt: the text sent into the session when the source reports an event.",
      );
    }
    if (input.maxFires !== undefined && (!Number.isInteger(input.maxFires) || input.maxFires < 1)) {
      throw new LoopInputError(
        `Invalid maxFires ${String(input.maxFires)}: use a whole number of at least 1.`,
      );
    }
    let expiresAt: number | undefined;
    if (input.expiresIn !== undefined) {
      const duration = parseDurationMs(input.expiresIn);
      if (duration === undefined) {
        throw new LoopInputError(
          `Invalid expiresIn "${input.expiresIn}": use a whole number followed by s, m or h, for example 30s, 10m or 2h.`,
        );
      }
      expiresAt = this.now() + duration;
    }
    const guard =
      input.guard === undefined
        ? undefined
        : resolveGuard(input.guard, input.cwd, " Omit the option for a loop that always wakes.");

    this.ownScope(input);
    const session = await this.sessions.session(input);
    const active = [...session.tasks.values()].filter(
      (task) =>
        (task.kind === "prompt-loop" || task.kind === "cmd-loop" || task.kind === "event-loop") &&
        (task.status === "running" || task.status === "paused"),
    );
    if (active.length >= MAX_LOOPS) {
      throw new LoopInputError(
        `This session already has ${String(MAX_LOOPS)} active loop tasks; complete or delete one with pretty_task_loop_delete before creating another.`,
      );
    }

    const createdAt = this.now();
    const name = input.name?.trim();
    const task: EventLoopTask = {
      id: this.sessions.createId(session, "event-loop"),
      kind: "event-loop",
      name: name !== undefined && name.length > 0 ? name : deriveLoopName(prompt),
      status: "running",
      createdAt,
      updatedAt: createdAt,
      fires: 0,
      trigger: { source },
      ...(params === undefined ? {} : { params }),
      listening: false,
      prompt,
      ...(guard === undefined ? {} : { guard }),
      ...(input.maxFires !== undefined ? { maxFires: input.maxFires } : {}),
      ...(expiresAt !== undefined ? { expiresAt } : {}),
      ...(input.autoStartFile === undefined ? {} : { autoStartFile: input.autoStartFile }),
      iterations: [],
    };
    session.tasks.set(task.id, task);
    await this.sessions.persist(session);
    try {
      await writePromptText(session.directory, task.id, task.prompt);
    } catch {
      await removePromptText(session.directory, task.id);
    }
    return this.view(task, session.directory);
  }

  /** Store whether the user asked an event loop to listen (intent only, ADR-0056). */
  async setListening(
    scope: TaskScope & { readonly id: string },
    listening: boolean,
  ): Promise<LoopTaskView | undefined> {
    this.ownScope(scope);
    const session = await this.sessions.session(scope);
    const task = this.findLoop(session, scope.id);
    if (task === undefined) return undefined;
    if (task.kind !== "event-loop") {
      throw new LoopInputError(
        "Only an event loop listens; a scheduled loop fires on its own schedule.",
      );
    }
    if (task.listening !== listening) {
      task.listening = listening;
      task.updatedAt = this.now();
      await this.sessions.persist(session);
    }
    return this.view(task, session.directory);
  }

  /** Persist the window after events arrive while the loop is suspended (ADR-0056). */
  async recordEventSuspend(
    input: TaskScope & {
      readonly id: string;
      readonly window: readonly string[];
      readonly lastEventAt: number;
      readonly pendingKeys?: readonly string[];
      readonly pendingCount?: number;
    },
  ): Promise<LoopTaskView | undefined> {
    this.ownScope(input);
    const session = await this.sessions.session(input);
    const task = this.findLoop(session, input.id);
    if (task?.kind !== "event-loop") return undefined;
    task.dedupeWindow = [...input.window];
    task.lastEventAt = input.lastEventAt;
    if (input.pendingKeys !== undefined) task.pendingWakeKeys = [...input.pendingKeys];
    if (input.pendingCount !== undefined) task.pendingWakeCount = input.pendingCount;
    task.updatedAt = input.lastEventAt;
    await this.sessions.persist(session);
    return this.view(task, session.directory);
  }

  /**
   * Deliver one event wake. The prompt is read fresh, every arriving key goes
   * into the dedupe window, pending keys are cleared, and `wakeEvent` describes
   * the one data line appended to the prompt (ADR-0056).
   */
  async wakeEvent(
    input: TaskScope & {
      readonly id: string;
      readonly source: string;
      readonly keys: readonly string[];
      readonly total: number;
      readonly window: readonly string[];
      readonly lastEventAt: number;
      /** Payload previews for this delivery only; never stored on the loop record. */
      readonly events?: readonly WakeEvent[];
    },
  ): Promise<LoopTaskView | undefined> {
    this.ownScope(input);
    const session = await this.sessions.session(input);
    const task = this.findLoop(session, input.id);
    if (task?.kind !== "event-loop") return undefined;
    if (task.status !== "running") return this.view(task, session.directory);
    const at = this.now();
    if (task.expiresAt !== undefined && at >= task.expiresAt) {
      endRecord(task, at, "completed");
      await this.sessions.persist(session);
      return this.view(task, session.directory);
    }
    const read = await readPromptText(session.directory, task);
    task.dedupeWindow = [...input.window];
    task.lastEventAt = input.lastEventAt;
    task.pendingWakeKeys = undefined;
    task.pendingWakeCount = undefined;
    task.fires += 1;
    task.lastFireAt = at;
    task.updatedAt = at;
    const final = task.maxFires !== undefined && task.fires >= task.maxFires;
    if (final) endRecord(task, at, "completed");
    const basePrompt = appendWakeEventLine(
      read.text,
      formatWakeEventLine(input.source, input.keys, input.total),
    );
    const blocks = formatWakeEventBlocks(input.source, input.keys, input.total, input.events ?? []);
    const prompt = blocks.length > 0 ? `${basePrompt}\n${blocks}` : basePrompt;
    await this.sessions.persist(session);
    await this.onFire?.({
      task,
      at,
      fire: task.fires,
      session,
      prompt,
      final,
      wakeEvent: { source: input.source, keys: [...input.keys], total: input.total },
    });
    return this.view(task, session.directory);
  }

  /**
   * The manual `loop_fire` probe for an event loop: one wake with the current
   * prompt and no event data line. It touches neither the dedupe window nor the
   * suspended wake state (ADR-0056).
   */
  async fireEventNow(
    input: TaskScope & { readonly id: string },
  ): Promise<LoopTaskView | undefined> {
    this.ownScope(input);
    const session = await this.sessions.session(input);
    const task = this.findLoop(session, input.id);
    if (task === undefined) return undefined;
    if (task.kind !== "event-loop") {
      throw new LoopInputError("Only a command loop can be fired by hand.");
    }
    if (task.status !== "running" && task.status !== "paused") {
      throw new LoopInputError(
        `Loop "${task.id}" has ended (${task.status}), so there is no fire to start. Create a new loop instead.`,
      );
    }
    const at = this.now();
    const fire = -((task.manualFires ?? 0) + 1);
    task.manualFires = -fire;
    const read = await readPromptText(session.directory, task);
    task.updatedAt = at;
    await this.sessions.persist(session);
    await this.onFire?.({
      task,
      at,
      fire,
      session,
      prompt: read.text,
      final: false,
    });
    return this.view(task, session.directory);
  }

  async create(input: CreateLoopInput): Promise<LoopTaskView> {
    const resolution = resolveSchedule(input.schedule);
    if (resolution.kind === "rejected") {
      throw invalidScheduleError(input.schedule, resolution.problem);
    }
    const recurrence = resolution.recurrence;

    const prompt = input.prompt?.trim() ?? "";
    const command = input.command?.trim() ?? "";
    // A loop fires exactly one thing. Both or neither is a mistake to name, not
    // to resolve by guessing which one the user meant (ADR-0006).
    if (prompt.length > 0 && command.length > 0) {
      throw new LoopInputError(
        "A loop fires either a prompt or a command, not both: drop the prompt to run a command in the background, or drop the command to wake the model with a message.",
      );
    }
    if (prompt.length === 0 && command.length === 0) {
      throw new LoopInputError(
        "A loop needs a prompt or a command: the prompt is the text sent into the session each time it fires, the command is run as a background process like pretty_task_bg_run.",
      );
    }
    if (prompt.length > 0) {
      // Silently ignoring these would leave the user believing a working
      // directory or a wake-on-failure notice applies to a loop that runs nothing.
      const misplaced = [
        input.workingDirectory !== undefined ? "cwd" : undefined,
        input.env !== undefined ? "env" : undefined,
        input.wakeOnFailure !== undefined ? "wakeOnFailure" : undefined,
        input.notifyExitCodes !== undefined ? "notifyExitCodes" : undefined,
      ].filter((option): option is string => option !== undefined);
      if (misplaced.length > 0) {
        throw new LoopInputError(
          `Invalid ${misplaced.join(", ")} for a prompt loop: only a command loop has a working directory, extra environment variables and a wake-on-failure notice. This loop has a prompt and runs no command.`,
        );
      }
    }

    // A gate is what a prompt loop has instead of the exit-code gate a command loop
    // already carries, so offering one to a command loop is a mistake to name.
    if (command.length > 0 && input.guard !== undefined) {
      throw new LoopInputError(
        "Invalid guard for a command loop: its exit code is already its gate, so a loop that runs a command has nothing for one to gate. Use notifyExitCodes to make it a subscriber, or give the loop a prompt to gate its wake-ups.",
      );
    }
    const guard =
      input.guard === undefined
        ? undefined
        : resolveGuard(input.guard, input.cwd, " Omit the option for a loop that always wakes.");

    if (input.maxFires !== undefined && (!Number.isInteger(input.maxFires) || input.maxFires < 1)) {
      throw new LoopInputError(
        `Invalid maxFires ${String(input.maxFires)}: use a whole number of at least 1.`,
      );
    }

    const notifyExitCodes = input.notifyExitCodes?.slice();
    if (notifyExitCodes !== undefined) {
      const unusable = notifyExitCodes.filter(
        (code) => !Number.isInteger(code) || code < 1 || code > 255,
      );
      if (notifyExitCodes.length === 0 || unusable.length > 0) {
        throw new LoopInputError(
          "Invalid notifyExitCodes: use whole exit codes from 1 to 255, for example [1]. Exit 0 already means the check is healthy, so listing it would say nothing; omit the option for a loop that only reports failures.",
        );
      }
    }

    let expiresAt: number | undefined;
    if (input.expiresIn !== undefined) {
      const duration = parseDurationMs(input.expiresIn);
      if (duration === undefined) {
        throw new LoopInputError(
          `Invalid expiresIn "${input.expiresIn}": use a whole number followed by s, m or h, for example 30s, 10m or 2h.`,
        );
      }
      expiresAt = this.now() + duration;
    }

    // Creating a loop is a write, and a scope this store writes to is one it owns.
    this.ownScope(input);
    const session = await this.sessions.session(input);
    const active = [...session.tasks.values()].filter(
      (task) =>
        (task.kind === "prompt-loop" || task.kind === "cmd-loop" || task.kind === "event-loop") &&
        (task.status === "running" || task.status === "paused"),
    );
    if (active.length >= MAX_LOOPS) {
      throw new LoopInputError(
        `This session already has ${String(MAX_LOOPS)} active loop tasks; complete or delete one with pretty_task_loop_delete before creating another.`,
      );
    }

    const createdAt = this.now();
    const nextFireAt = recurrence.nextFire(createdAt);
    if (nextFireAt === null) {
      throw new LoopInputError(`Schedule "${recurrence.expression}" has no next fire time.`);
    }

    const name = input.name?.trim();
    const loopName =
      name !== undefined && name.length > 0 ? name : deriveLoopName(prompt || command);
    const shared = {
      name: loopName,
      status: "running" as const,
      createdAt,
      updatedAt: createdAt,
      schedule: recurrence.expression,
      fires: 0,
      nextFireAt,
      ...(input.maxFires !== undefined ? { maxFires: input.maxFires } : {}),
      ...(expiresAt !== undefined ? { expiresAt } : {}),
    };

    // Recorded absolute so the panel and a later fire agree on the directory
    // even though the record outlives the turn that made it.
    const cwd =
      input.workingDirectory === undefined
        ? {}
        : { cwd: resolve(input.cwd, input.workingDirectory) };

    let task: LoopTask;
    if (prompt.length > 0) {
      task = {
        ...shared,
        id: this.sessions.createId(session, "prompt-loop"),
        kind: "prompt-loop",
        prompt,
        ...(guard === undefined ? {} : { guard }),
        iterations: [],
      };
    } else {
      task = {
        ...shared,
        id: this.sessions.createId(session, "cmd-loop"),
        kind: "cmd-loop",
        command,
        ...cwd,
        ...(input.env !== undefined ? { env: { ...input.env } } : {}),
        ...(input.wakeOnFailure !== undefined ? { wakeOnFailure: input.wakeOnFailure } : {}),
        ...(notifyExitCodes !== undefined ? { notifyExitCodes } : {}),
        fireHistory: [],
      };
    }

    // The record goes down first: a create that cannot write the prompt file
    // still records the loop, and its first fire rebuilds the file from the
    // record; writing first would leave a file behind for a loop that was never
    // saved (ADR-0024).
    session.tasks.set(task.id, task);
    await this.sessions.persist(session);
    if (task.kind === "prompt-loop") {
      try {
        await writePromptText(session.directory, task.id, task.prompt);
      } catch {
        // A failed write leaves no prompt file rather than half of one; the
        // first fire rebuilds it from the record and warns there.
        await removePromptText(session.directory, task.id);
      }
    }
    return this.view(task, session.directory);
  }

  /**
   * Loops of the session, in record order, finished ones included as history. A
   * read of another session's loops is the panel's "others" view: it goes through
   * {@link readSession}, so displaying them never makes them this session's to fire.
   */
  async list(scope: TaskScope): Promise<LoopTaskView[]> {
    const session = await this.readSession(scope);
    return [...session.tasks.values()]
      .filter(
        (task) =>
          task.kind === "prompt-loop" || task.kind === "cmd-loop" || task.kind === "event-loop",
      )
      .map((task) => this.view(task, session.directory));
  }

  async get(scope: TaskScope, id: string): Promise<LoopTaskView | undefined> {
    const session = await this.readSession(scope);
    const task = this.findLoop(session, id);
    return task === undefined ? undefined : this.view(task, session.directory);
  }

  /**
   * Change one loop: a pause/resume/complete transition, a retune, a new prompt, or
   * any of them in one call. A retune re-arms a running loop from `now` — never from
   * the slot the old schedule had already picked — and only stores the expression on
   * a paused one, which arms onto it when resumed. A new prompt rewrites the file
   * every fire reads and leaves the recorded seed alone, so the wording can be
   * refined without rebuilding the loop: the id, the fire count and every recorded
   * iteration survive. Nothing is rebuilt and nothing is thrown for a write that
   * fails — the file keeps its text and the result says so. An unusable expression
   * is refused before the record changes, on the same message
   * `pretty_task_loop_create` gives (ADR-0006).
   */
  async update(input: UpdateLoopInput): Promise<LoopUpdateResult | undefined> {
    this.ownScope(input);
    const session = await this.sessions.session(input);
    const task = this.findLoop(session, input.id);
    if (task === undefined) return undefined;

    // The prompt goes to the one file the create path wrote, addressed by the id the
    // caller already holds (ADR-0024). A text that cannot be written there is refused
    // before anything else happens; the write itself waits for the schedule to be
    // accepted, so a call that asked for both does not half-apply when the expression
    // is unusable.
    const replacement =
      input.prompt === undefined ? undefined : replaceablePrompt(task, input.prompt);

    const now = this.now();
    let outcome: LoopUpdateOutcome | undefined;
    let changed = false;

    if (input.schedule !== undefined) {
      if (task.kind === "event-loop") {
        throw new LoopInputError(
          "An event loop has no schedule to retune: its source decides when it fires.",
        );
      }
      const resolution = resolveSchedule(input.schedule);
      if (resolution.kind === "rejected") {
        throw invalidScheduleError(input.schedule, resolution.problem);
      }
      const recurrence = resolution.recurrence;
      const nextFireAt = recurrence.nextFire(now);
      if (nextFireAt === null) {
        throw new LoopInputError(`Schedule "${recurrence.expression}" has no next fire time.`);
      }
      // A finished loop keeps the schedule it finished on: there is nothing left to
      // arm, and rewriting the record would misreport how it ended.
      if (task.status === "running" || task.status === "paused") {
        task.schedule = recurrence.expression;
        // Nobody rewrites the rhythm of a loop they are watching: a retune
        // announces a fresh look, so an outstanding signal goes with it.
        if (task.kind === "cmd-loop") {
          task.signalRaised = undefined;
          task.signalRaisedAt = undefined;
        }
        // The old slot is abandoned; a paused loop keeps no next fire to move.
        if (task.status === "running") task.nextFireAt = nextFireAt;
        outcome = "rescheduled";
        changed = true;
      } else {
        outcome = "already-completed";
      }
    }

    // A write that fails is reported, not thrown: the file keeps the text it had, and
    // the retune or transition this call also carried still applies.
    const promptWrite =
      replacement === undefined
        ? undefined
        : await this.replacePromptText(session.directory, task.id, replacement);

    // A gate belongs to the loop rather than to one transition: it applies whether or
    // not the call also carried an action, and it goes first so an explicit pause still
    // names itself in the outcome (ADR-0033).
    if (input.guard !== undefined) {
      if (task.kind === "cmd-loop") {
        throw new LoopInputError(
          `Loop "${task.id}" runs a command, so it has no guard to change: its exit code is already its gate. Use notifyExitCodes to make it a subscriber.`,
        );
      }
      if (input.guard === "off") {
        task.guard = undefined;
        outcome = "unguarded";
      } else {
        // `resolveGuard` owns the shape check, so the update and the create cannot
        // disagree about what a valid gate is (ADR-0035).
        task.guard = resolveGuard(input.guard, input.cwd, ' Pass "off" to remove the gate.');
        outcome = "guarded";
      }
      // A gate that just changed has refused nothing: the streak and the reason it
      // carried describe a gate that is no longer there.
      task.consecutiveRefusals = undefined;
      task.lastGuardRefusal = undefined;
      changed = true;
    }

    // pi-lens-ignore: switch-without-default -- every action has its case and `undefined` is one; a default would have nothing to do
    switch (input.action) {
      case undefined:
        // A retune alone; the schedule branch above owns the outcome.
        break;

      case "pause":
        if (task.status === "paused") {
          outcome = "already-paused";
        } else if (task.status !== "running") {
          outcome = "already-completed";
        } else {
          task.status = "paused";
          task.nextFireAt = undefined;
          outcome = "paused";
          changed = true;
        }
        break;

      case "resume":
        if (task.status === "running") {
          outcome = "already-running";
        } else if (task.status !== "paused") {
          outcome = "already-completed";
        } else if (task.maxFires !== undefined && task.fires >= task.maxFires) {
          endRecord(task, now, "completed");
          outcome = "completed-at-limit";
          changed = true;
        } else if (task.expiresAt !== undefined && now >= task.expiresAt) {
          endRecord(task, now, "completed");
          outcome = "completed-expired";
          changed = true;
        } else if (task.kind === "event-loop") {
          task.status = "running";
          outcome = "resumed";
          changed = true;
        } else {
          const recurrence = parseSchedule(task.schedule);
          if (recurrence === undefined) {
            endRecord(task, now, "failed", `invalid schedule "${task.schedule}"`);
            outcome = "failed";
            changed = true;
          } else {
            const nextFireAt = recurrence.nextFire(now);
            if (nextFireAt === null) {
              endRecord(task, now, "completed");
              outcome = "completed";
            } else {
              task.status = "running";
              task.nextFireAt = nextFireAt;
              outcome = "resumed";
            }
            changed = true;
          }
        }
        break;

      case "complete":
        if (task.status === "running" || task.status === "paused") {
          endRecord(task, now, "completed");
          outcome = "completed";
          changed = true;
        } else {
          outcome = "already-completed";
        }
        break;

      case "rearm": {
        // A rearm is a retune that keeps the expression: the same `nextFire(now)`
        // arithmetic, so a schedule that has drifted back onto a past slot lands
        // on the next boundary (ADR-0018). A paused loop holds no due time, so
        // there is nothing to realign until it is resumed.
        if (task.status === "paused") {
          outcome = "already-paused";
          break;
        }
        if (task.status !== "running") {
          outcome = "already-completed";
          break;
        }
        if (task.kind === "event-loop") {
          outcome = "rearmed";
          changed = true;
          break;
        }
        const recurrence = parseSchedule(task.schedule);
        if (recurrence === undefined) {
          endRecord(task, now, "failed", `invalid schedule "${task.schedule}"`);
          outcome = "failed";
          changed = true;
          break;
        }
        const nextFireAt = recurrence.nextFire(now);
        if (nextFireAt === null) {
          endRecord(task, now, "completed");
          outcome = "completed";
        } else {
          task.nextFireAt = nextFireAt;
          outcome = "rearmed";
        }
        if (task.kind === "cmd-loop") {
          task.signalRaised = undefined;
          task.signalRaisedAt = undefined;
        }
        changed = true;
        break;
      }

      case "clear-signal":
        // The one way to drop a latch without waiting for a healthy round; the
        // next fire reports the condition again through the next raised edge.
        if (task.kind !== "cmd-loop" || task.signalRaised !== true) {
          outcome = "no-signal";
          break;
        }
        task.signalRaised = undefined;
        task.signalRaisedAt = undefined;
        outcome = "signal-cleared";
        changed = true;
        break;
    }
    if (outcome === undefined && promptWrite !== undefined) {
      // A prompt is a change of its own, so a call that carried only one is not the
      // "neither action nor schedule" mistake. A write that failed still counts as
      // the call's business: the caller has to be told the text did not land.
      outcome = promptWrite.outcome === "written" ? "prompt-updated" : "prompt-write-failed";
    }

    if (outcome === undefined) {
      throw new LoopInputError(
        "Give an action, a schedule or a prompt: action pauses, resumes or completes the loop, schedule retunes when it fires, and prompt replaces the text every fire reads.",
      );
    }

    if (promptWrite?.outcome === "written" && task.kind !== "cmd-loop") {
      // The file holds readable text now, so a warning left by a fire that had to
      // fall back to the creation prompt is no longer true (ADR-0024).
      task.promptWarning = undefined;
      changed = true;
    }

    if (changed) {
      // Pause, resume, complete, retune and a rewritten prompt are the user-visible
      // changes of a loop, so each one moves the record up in the panel (ADR-0010).
      task.updatedAt = now;
      await this.sessions.persist(session);
    }
    // A loop that this call stopped must not wake the model for a fire it recorded
    // while the agent was busy: the queued wake is dropped before this call returns.
    // A cmd loop's running fire is stopped here too, by the same callback. A retune
    // on its own never stops a loop, so it never drops a wake.
    const stopped = input.action !== undefined && changed && task.status !== "running";
    if (stopped) await this.onCancel?.(task.id);
    return {
      view: this.view(task, session.directory),
      outcome,
      ...(promptWrite === undefined ? {} : { promptWrite }),
    };
  }

  /**
   * Run one fire now, outside the schedule (ADR-0018). It is a probe, not a
   * report: the fire is numbered from the negative side so it never takes a
   * schedule number, `nextFireAt` does not move, and the outcome touches neither
   * the failure streak nor the signal latch. The record and its output file are
   * the whole result, which is what makes a typo cost one command instead of a
   * slot and a backoff.
   */
  async fireNow(input: TaskScope & { readonly id: string }): Promise<LoopTaskView | undefined> {
    this.ownScope(input);
    const session = await this.sessions.session(input);
    const found = this.findLoop(session, input.id);
    if (found === undefined) return undefined;
    if (found.kind === "event-loop") {
      return this.fireEventNow(input);
    }
    if (found.kind !== "cmd-loop") {
      throw new LoopInputError("Only a command loop can be fired by hand.");
    }
    if (found.status !== "running" && found.status !== "paused") {
      throw new LoopInputError(
        `Loop "${found.id}" has ended (${found.status}), so there is no fire to start. Create a new loop instead.`,
      );
    }
    const loop: CmdLoopTask = found;
    const at = this.now();
    const fire = -((loop.manualFires ?? 0) + 1);
    loop.manualFires = -fire;
    this.pushFire(loop, { fire, at, outcome: "running", startedAt: at });
    // A fire is the loop's own transition, so the panel's sort key follows it (ADR-0010).
    loop.updatedAt = at;
    await this.sessions.persist(session);
    // Persisted first, so a crash mid-start still leaves a fire whose outcome is owed.
    await this.startCommandFire({ task: loop, at, fire, session, scope: input });
    return this.view(loop, session.directory);
  }

  async delete(scope: TaskScope, id: string): Promise<LoopTaskView | undefined> {
    this.ownScope(scope);
    const session = await this.sessions.session(scope);
    const task = this.findLoop(session, id);
    if (task === undefined) return undefined;
    const view = this.view(task, session.directory);
    session.tasks.delete(task.id);
    await this.sessions.persist(session);
    // The prompt file belongs to the loop: without the record it is a file nobody
    // can address, so deleting the loop deletes it too (ADR-0024).
    if (task.kind === "prompt-loop" || task.kind === "event-loop")
      await removePromptText(session.directory, task.id);
    // A guard log is the same kind of leftover, for a loop that had a command gate.
    await removeGuardOutput(session.directory, task.id);
    await this.onCancel?.(task.id);
    await this.onLoopDeleted?.(task.id);
    return view;
  }

  /**
   * Handle every loop whose next fire is due at `at`, across every session this
   * extension has loaded. Each due loop fires at most once per call: a pump that
   * arrives late drops the missed fires instead of replaying them in a storm.
   * The new count is persisted before `onFire` is called, so a crash cannot
   * wake the model twice for the same fire.
   *
   * Calls are serialized: a timer tick and a `turn_end` can ask at the same
   * moment, and two pumps reading the same `nextFireAt` would fire one loop
   * twice. A pump that arrives while another runs waits for it and then sees the
   * advanced `nextFireAt`.
   *
   * Returns the llm wakes only; a cmd fire is started through `onCommandFire`
   * before this promise resolves, so the caller never sees a fire unstarted.
   */
  async pump(at: number): Promise<LoopFire[]> {
    const run = (this.inFlight ?? Promise.resolve()).then(
      () => this.pumpOnce(at),
      () => this.pumpOnce(at),
    );
    this.inFlight = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /**
   * How a fire ended for the reader: a completed command succeeded, a stop by the
   * user interrupted it, a reported exit code signalled, and anything else failed.
   */
  private fireOutcome(loop: CmdLoopTask, result: FireResult): FireOutcome {
    if (result.status === "completed") return "success";
    if (result.killReason === "user") return "interrupted";
    return this.isSignal(loop, result) ? "signalled" : "failed";
  }

  /**
   * Record the end of a fire's child process: outcome, exit code, bytes and the
   * failure backoff. Returns nothing when the loop or its fire is already gone
   * (deleted, or history trimmed), so a late child can never resurrect a record.
   */
  async completeFire(result: FireResult): Promise<CompletedFire | undefined> {
    for (const { session } of await this.ownedSessions()) {
      const loop = this.findCmdLoop(session, result.parentId);
      if (loop === undefined) continue;
      const fire = loop.fireHistory.find((entry) => entry.fire === result.fire);
      if (fire === undefined) return undefined;

      const at = this.now();
      const { ending } = result;
      fire.outcome = this.fireOutcome(loop, result);
      Object.assign(
        fire,
        definedFireEnding({
          ...ending,
          endedAt: ending.endedAt ?? at,
          durationMs: Math.max(0, ending.durationMs),
        }),
      );
      loop.lastExitCode = ending.exitCode ?? null;
      loop.lastOutputPath = result.outputPath;
      loop.lastOutputBytes = ending.outputBytes;
      loop.updatedAt = at;

      // A signal wakes once per raised condition, so the latch turns repeat
      // reports into history rather than a wall of wakes (ADR-0018).
      // A manual fire is a probe: it records what happened and its output file,
      // and leaves the schedule, the streak and the latch exactly as they were.
      const manual = fire.fire < 0;
      const raised = !manual && fire.outcome === "signalled" && loop.signalRaised !== true;
      if (manual) {
        // Nothing to do: the record above already carries the outcome.
      } else if (fire.outcome === "failed") {
        this.noteFailure(loop, at);
      } else if (fire.outcome === "success") {
        // A healthy round clears both the failure streak and the outstanding
        // signal: `exit 0` means the condition is gone (ADR-0018).
        loop.consecutiveFailures = 0;
        loop.signalRaised = undefined;
        loop.signalRaisedAt = undefined;
      } else if (raised) {
        loop.signalRaised = true;
        loop.signalRaisedAt = at;
      }

      await this.sessions.persist(session);
      return {
        loop,
        fire,
        failed: fire.outcome === "failed",
        signalled: fire.outcome === "signalled",
        raised,
      };
    }
    return undefined;
  }

  /**
   * Charge a settled turn to every loop that had a fire in it (ticket #46). One
   * turn can be the fire of several loops: every loop that came due while the
   * agent was busy is bound and delivered into the same turn, so the settle hands
   * over one entry per loop and each loop moves its own schedule.
   *
   * A failed turn is a failed fire like a command's: it leaves its error and time
   * on the record and backs the schedule off. A turn that finished is the healthy
   * round that clears the streak. A turn the user stopped changes nothing — the
   * person behind the loop is not a broken provider — and so does a turn nothing
   * was observed about: no evidence must not read as a success.
   *
   * The closed iterations and the loops they are charged to are one record, so this
   * writes the session once for the whole settle rather than once per half of it.
   */
  async completeTurns(scope: TaskScope, turns: readonly IterationResult[]): Promise<void> {
    if (turns.length === 0) return;
    const session = await this.sessions.session(scope);
    const at = this.now();
    for (const turn of turns) {
      const loop = this.findLoop(session, turn.id);
      if (loop === undefined || loop.kind === "cmd-loop") continue;
      if (turn.end === "aborted" || turn.end === "unobserved") continue;

      if (turn.end === "failed") {
        // A failure that said nothing clears what the fire before it said: the pair
        // must name the same fire.
        loop.lastError = turn.error;
        loop.lastFailureAt = at;
        this.noteFailure(loop, at);
      } else {
        loop.consecutiveFailures = 0;
        loop.lastError = undefined;
        loop.lastFailureAt = undefined;
      }
      loop.updatedAt = at;
    }
    await this.sessions.persist(session);
  }

  private async pumpOnce(at: number): Promise<LoopFire[]> {
    const fires: LoopFire[] = [];
    const commandFires: CommandFire[] = [];

    for (const { scope, session } of await this.ownedSessions()) {
      let changed = false;
      /** Due prompt loops whose gate is still to be checked for this session (ADR-0035). */
      const gated: Array<{ record: PromptLoopTask; recurrence: Recurrence }> = [];
      for (const record of session.tasks.values()) {
        if (record.kind === "event-loop") {
          // Event loops have no schedule to fire on, so the pump is their only
          // clock; without this an expired loop stays running and listened forever.
          if (
            record.status === "running" &&
            record.expiresAt !== undefined &&
            at >= record.expiresAt
          ) {
            endRecord(record, at, "completed");
            changed = true;
          }
          continue;
        }
        if (record.kind !== "prompt-loop" && record.kind !== "cmd-loop") continue;
        if (record.status !== "running") continue;

        const common = this.commonDueCheck(record, at);
        if (common === "finished") {
          changed = true;
          continue;
        }
        if (common === "rearmed") {
          changed = true;
          continue;
        }
        if (common === "skip") continue;
        const recurrence = common.recurrence;

        if (record.kind === "prompt-loop") {
          // The gate can be a command, so it is checked with the other due loops
          // once this walk is done: a serial gate would let one slow check hold
          // every other loop's slot (ADR-0035).
          gated.push({ record, recurrence });
          continue;
        }

        const fire = record.fires + 1;
        record.fires = fire;
        record.lastFireAt = at;
        record.updatedAt = at;
        changed = true;

        if (record.fireHistory.some((entry) => entry.outcome === "running")) {
          // The previous command is still going. Starting a second copy would
          // race two writes on one output file; the slot is consumed and shown
          // as skipped, never silently dropped (ADR-0015).
          record.missedFires = (record.missedFires ?? 0) + 1;
          this.pushFire(record, { fire, at, outcome: "skipped" });
          this.advanceSchedule(record, recurrence, at);
          continue;
        }

        this.pushFire(record, { fire, at, outcome: "running", startedAt: at });
        // The scope came with the session: the pump only walks scopes it owns, so a
        // command always knows which session's cwd and store the child belongs to.
        commandFires.push({ task: record, at, fire, session, scope });
        this.advanceSchedule(record, recurrence, at);
      }

      // Gates are checked together and applied one by one: a command gate can run
      // for seconds, and awaiting it inside the walk above would hold every other
      // loop's slot for the same time (ADR-0035).
      if (gated.length > 0) {
        const checked = await Promise.all(
          gated.map(async (entry) => ({
            entry,
            verdict: await this.gateVerdict(session, entry.record),
          })),
        );
        for (const { entry, verdict } of checked) {
          const { record, recurrence } = entry;
          if (verdict.refusal !== undefined) {
            // A closed gate consumes the slot without waking anyone: `fires` counts
            // the turns this loop produced, so a refused fire takes no number and
            // carries its own streak instead (ADR-0033).
            record.consecutiveRefusals = (record.consecutiveRefusals ?? 0) + 1;
            record.lastGuardRefusal = { at, reason: verdict.refusal };
            changed = true;
            this.advanceSchedule(record, recurrence, at);
            continue;
          }
          // A fire that passes is the fresh observation the streak was waiting for;
          // the fire below marks the record changed in any case.
          record.consecutiveRefusals = undefined;
          record.lastGuardRefusal = undefined;
          // Every fire reads the file (ADR-0024): editing it is how the user
          // changes what the loop says, so the text is never cached on the record.
          const read = await readPromptText(session.directory, record);
          // The warning describes this read, so a clean one clears it again.
          record.promptWarning = read.warning;
          const final = record.maxFires !== undefined && record.fires + 1 >= record.maxFires;
          record.fires += 1;
          record.lastFireAt = at;
          // A fire is the loop's own transition, so the panel's sort key follows it
          // even when the resulting turn records no tool calls (ADR-0010).
          record.updatedAt = at;
          fires.push({
            task: record,
            at,
            fire: record.fires,
            session,
            final,
            // What the gate command found travels with the wake, so the turn starts
            // knowing it instead of spending a call to look again (ADR-0035).
            prompt: withGuardContext(read.text, verdict.context),
          });
          changed = true;
          this.advanceSchedule(record, recurrence, at);
        }
      }

      if (changed) await this.sessions.persist(session);
    }

    for (const fire of fires) await this.onFire?.(fire);
    // Persisted above, so the child's start can never be lost by a crash that
    // keeps the fire record: a fire that was recorded always gets an outcome.
    for (const fire of commandFires) await this.startCommandFire(fire);
    return fires;
  }

  /**
   * What the gate says about this fire: a refusal, or a pass that may carry what the
   * command printed (ADR-0035). The decision itself lives in `guard.ts`; this only
   * hands it the session the command runs in.
   */
  private async gateVerdict(
    session: OwnedTaskSession,
    loop: PromptLoopTask,
  ): Promise<GuardVerdict> {
    return evaluateGuard(loop, { directory: session.directory, supervise: this.supervise });
  }

  /**
   * The checks both kinds share: the cap, expiry, a schedule that no longer
   * parses, a record with no due time, and the due test itself.
   */
  private commonDueCheck(
    record: LoopBase,
    at: number,
  ): "finished" | "rearmed" | "skip" | { recurrence: Recurrence } {
    if (record.maxFires !== undefined && record.fires >= record.maxFires) {
      endRecord(record, at, "completed");
      return "finished";
    }
    if (record.expiresAt !== undefined && at >= record.expiresAt) {
      endRecord(record, at, "completed");
      return "finished";
    }

    const recurrence = parseSchedule(record.schedule);
    if (recurrence === undefined) {
      endRecord(record, at, "failed", `invalid schedule "${record.schedule}"`);
      return "finished";
    }

    if (record.nextFireAt === undefined) {
      // A running record without a due time (for example from an older
      // generation) is armed from now rather than fired immediately.
      const nextFireAt = recurrence.nextFire(at);
      if (nextFireAt === null) {
        endRecord(record, at, "completed");
      } else {
        record.nextFireAt = nextFireAt;
      }
      return "rearmed";
    }

    if (record.nextFireAt > at) return "skip";
    return { recurrence };
  }

  /** Cap, then the next due time; a schedule with no future fire ends the loop. */
  private advanceSchedule(task: LoopBase, recurrence: Recurrence, at: number): void {
    if (task.maxFires !== undefined && task.fires >= task.maxFires) {
      endRecord(task, at, "completed");
      return;
    }
    const nextFireAt = nextFireBeyondGap(recurrence, at);
    if (nextFireAt === null) {
      endRecord(task, at, "completed");
    } else {
      task.nextFireAt = nextFireAt;
    }
  }

  private async startCommandFire(fire: CommandFire): Promise<void> {
    const loop = fire.task;
    const record = loop.fireHistory.find((entry) => entry.fire === fire.fire);
    if (record === undefined) return;

    let started: { taskId: string } | undefined;
    let error: string | undefined;
    try {
      started = await this.onCommandFire?.(fire);
      if (started === undefined) error = "no process runner is configured for this command loop";
    } catch (caught) {
      error = messageOf(caught);
    }

    const at = this.now();
    if (started === undefined) {
      // The child never existed, so this fire is a failure with no output; it
      // backs the schedule off like any other failure and shows as such.
      record.outcome = "failed";
      record.endedAt = at;
      record.durationMs = 0;
      record.error = error;
      if (fire.fire > 0) this.noteFailure(loop, at);
    } else {
      record.taskId = started.taskId;
    }
    loop.updatedAt = at;
    await this.sessions.persist(fire.session);
  }

  private pushFire(loop: CmdLoopTask, fire: FireRecord): void {
    loop.fireHistory.push(fire);
    // Oldest first, newest at the right: the strip in the row reads left to
    // right in time, and trimming the left keeps that direction stable.
    const overflow = loop.fireHistory.length - FIRE_HISTORY_LIMIT;
    if (overflow > 0) loop.fireHistory.splice(0, overflow);
  }

  /**
   * True when a finished fire's exit code means "the check has something to
   * report" rather than "the loop is broken" (ADR-0018). Exit 0 is success by
   * definition and a kill by the user is not the command's own word, so neither
   * can be a signal.
   */
  private isSignal(loop: CmdLoopTask, result: FireResult): boolean {
    if (result.status === "completed" || result.killReason === "user") return false;
    const codes = loop.notifyExitCodes;
    if (codes === undefined || result.ending.exitCode === undefined) return false;
    if (result.ending.exitCode === null) return false;
    return codes.includes(result.ending.exitCode);
  }

  /**
   * A failed fire doubles the wait, up to one hour, counting from the failure.
   * The next natural fire time is never pulled earlier: a long schedule keeps
   * its spacing and a short one gets the room the failure asked for.
   */
  private noteFailure(loop: LoopBase | EventLoopTask, at: number): void {
    loop.consecutiveFailures = (loop.consecutiveFailures ?? 0) + 1;
    if (loop.status !== "running" || loop.nextFireAt === undefined) return;
    const base = Math.max(1, loop.nextFireAt - (loop.lastFireAt ?? loop.nextFireAt));
    const factor = 2 ** Math.min(loop.consecutiveFailures, BACKOFF_DOUBLINGS);
    const delay = Math.min(base * factor, MAX_BACKOFF_MS);
    loop.nextFireAt = Math.max(loop.nextFireAt, at + delay);
  }

  /** A scope this extension runs in or writes to: the only kind the pump drives. */
  private ownScope(scope: TaskScope): void {
    // Keyed exactly as TaskSessions keys its map, so the same session is meant
    // by both.
    this.owned.set(sessionTaskDirectory(scope.cwd, scope.sessionId), scope);
  }

  /**
   * The session a read looks at. A scope this extension owns is the shared, live
   * session; any other is read from disk and never joins the hub, so a session
   * that is only being displayed cannot be pumped, woken or written.
   */
  private readSession(scope: TaskScope): Promise<AnyTaskSession> {
    const directory = sessionTaskDirectory(scope.cwd, scope.sessionId);
    return this.owned.has(directory) ? this.sessions.session(scope) : this.sessions.read(scope);
  }

  /**
   * The sessions the pump drives, each with the scope that fires its commands.
   * Deliberately not `TaskSessions.loaded()`: that set also holds sessions a panel
   * merely visited, and a visit must never fire their schedules.
   */
  private ownedSessions(): Promise<Array<{ scope: TaskScope; session: OwnedTaskSession }>> {
    return Promise.all(
      [...this.owned.values()].map(async (scope) => ({
        scope,
        session: await this.sessions.session(scope),
      })),
    );
  }

  private findLoop(session: AnyTaskSession, id: string): LoopTask | undefined {
    const task = session.tasks.get(id);
    return task?.kind === "prompt-loop" || task?.kind === "cmd-loop" || task?.kind === "event-loop"
      ? task
      : undefined;
  }

  private findCmdLoop(session: AnyTaskSession, id: string): CmdLoopTask | undefined {
    const task = session.tasks.get(id);
    return task?.kind === "cmd-loop" ? task : undefined;
  }

  /**
   * Write an update's new prompt text through the same helper the create path uses,
   * and report a failure instead of throwing: the file keeps the text it had, which
   * is what the caller needs to be able to count on (ADR-0024).
   */
  private async replacePromptText(
    directory: string,
    loopId: string,
    text: string,
  ): Promise<PromptWriteResult> {
    try {
      await writePromptText(directory, loopId, text);
      return { outcome: "written" };
    } catch (error) {
      return { outcome: "failed", error: messageOf(error) };
    }
  }

  /**
   * A loop as its callers read it. `directory` is the session's task directory:
   * the prompt file's address is derived from it, never stored (ADR-0024).
   */
  private view(task: LoopTask, directory: string): LoopTaskView {
    const view: AssembledView = { task };
    if (task.status === "running" && task.nextFireAt !== undefined) {
      view.untilNextFireMs = Math.max(0, task.nextFireAt - this.now());
    }
    if (task.kind !== "cmd-loop") view.promptFile = loopPromptPath(directory, task.id);
    return view;
  }
}

/**
 * The ending fields that are present. An absent one leaves the record as it was: a
 * child that reported no exit code (a skip, a start that never returned) must not
 * write `undefined` over a value already on disk.
 */
function definedFireEnding(ending: FireEnding): FireEnding {
  return Object.fromEntries(
    Object.entries(ending).filter(([, value]) => value !== undefined),
  ) as FireEnding;
}
