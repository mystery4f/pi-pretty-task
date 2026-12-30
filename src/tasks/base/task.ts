/**
 * The Task record: the supertype of every tracked unit of work (ADR-0005).
 *
 * A Task carries what the kinds share — id, name, status and timeline. The
 * `kind` discriminator selects the arm, so fields that only mean something for
 * one kind live on that arm instead of being optional on a single flat object.
 * The `process`, `prompt-loop`, `cmd-loop`, `chain` and `event-loop` arms are the
 * five kinds, and all of them live in this one union so the store and the panel can
 * carry them together (ADR-0005).
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import type { Iteration } from "../loop/iteration.js";

/**
 * Lifecycle of a task, shared by every kind.
 *
 * `waiting`, `skipped` and `stopped` exist for a chain's steps, which are queued
 * before they run and can end without ever being started (ADR-0013): a step
 * waits its turn, is skipped when the step ahead of it failed, and is stopped
 * when the user stops the chain.
 */
export type TaskStatus =
  /** Queued but not started: a chain step whose turn has not come yet. */
  | "waiting"
  | "running"
  | "paused"
  /** Ended at exit 0, or a chain whose queue ran out. */
  | "completed"
  | "failed"
  /** Ended without running: a queued step the user's stop settled (never started). */
  | "stopped"
  /** Never ran, because the step ahead of it did not succeed. */
  | "skipped"
  | "killed"
  | "interrupted";

/**
 * Why a running task was stopped, in the glossary's four words: the user asked,
 * a timeout ran out, the output cap was reached, or the process is shutting down.
 * A killed task always carries one, so a reader can tell a user's decision from
 * the system's.
 */
export type KillReason = "user" | "timeout" | "output_cap" | "shutdown";

/** Which kind of work a task represents. */
export type TaskKind = "process" | "prompt-loop" | "cmd-loop" | "chain" | "event-loop";

/** Fields every task carries, whatever its kind. */
export interface TaskBase {
  /** Short id the user can quote in a later message. */
  readonly id: string;
  readonly kind: TaskKind;
  readonly name: string;
  status: TaskStatus;
  /** Epoch milliseconds. */
  readonly createdAt: number;
  /**
   * Epoch milliseconds of the last change a reader cares about, and the panel's
   * sort key (ADR-0010). Starts equal to `createdAt` and moves only on a real
   * transition: start, finish, kill and interrupt of a task, a stop whose tree
   * survived, a loop fire, one of that loop's iterations settling, and
   * pause/resume/complete/retune. Output growth never moves it — a running command
   * writes bytes every tick, which would pin the order to whichever task wrote last
   * instead of which one changed.
   */
  updatedAt: number;
  /** Epoch milliseconds; absent while the task is still running. */
  /** Epoch milliseconds; absent while the task is still running. */
  endedAt?: number;
  /**
   * Why the task ended abnormally, when that is known. A process also uses it while it
   * is still running, for a stop that could not end it: a kill that lost to a
   * surviving tree says so here instead of leaving the record silently `running`.
   */
  error?: string;
}

/**
 * A background process: the kind `pretty_task_bg_run` starts and the only kind a cmd-loop
 * fire produces (ADR-0014). A child process carries the link back to its loop
 * and nothing more — its id stays an ordinary process id (ADR-0016).
 */
export interface ProcessTask extends TaskBase {
  readonly kind: "process";
  readonly command: string;
  /** Directory the command runs in. */
  readonly cwd: string;
  /** Output file holding stdout and stderr in emission order. */
  readonly outputPath: string;
  pid?: number;
  exitCode?: number | null;
  /** Bytes written to the output file so far. */
  outputBytes: number;
  /** Present exactly when the task was killed, naming who asked for the kill. */
  killReason?: KillReason;
  /**
   * The record this process belongs to, when it is a child rather than a row of
   * its own (ADR-0014): the cmd loop when a fire started it, or the chain when
   * it is one of its steps (ADR-0013). Mutable on purpose — a queued step is
   * adopted into a chain while it may still be running, and replacing the
   * record would lose the process the supervisor is watching.
   */
  parentId?: string;
  /** One-based fire number of the owning loop; present exactly with a loop's `parentId`. */
  readonly fire?: number;
  /**
   * Where the task came from, when it was not a background call: a foreground
   * command that was let go instead of waited for (ADR-0020). Absent for an
   * ordinary start, a fire and a chain step, so a reader can tell a task the
   * user began as a background task from one that became one.
   */
  readonly origin?: "foreground";
  /**
   * Why a foreground command stopped being waited for, and how long it had held the
   * front. Present exactly with `origin: "foreground"` on the path that adopted it;
   * absent on records written before ADR-0026 and on the shutdown path that had no
   * adoption to report.
   */
  readonly detached?: {
    readonly trigger: "shortcut" | "timeout" | "shutdown";
    readonly heldSeconds: number;
  };
  /**
   * Present exactly when the caller asked this task not to cross a reload
   * (ticket #70). Absent means the default, `handover`: the load that stays may
   * take the running process over (ADR-0046). `detach` means the tree is killed
   * at the reload and the record ends there, so a one-shot that mutates the world
   * never continues under a session it did not start in.
   */
  readonly onReload?: "detach";
}

/**
 * One fire of a cmd loop: a child process task plus how that fire ended. The
 * record lives on the loop so the panel can show the last fires without loading
 * their process records (ADR-0015); `taskId` points at the child when it exists.
 */
/**
 * How a fire ended. `signalled` belongs to a command loop that declared
 * `notifyExitCodes`: the check has something to report, which is not the same
 * as the loop being broken (ADR-0018).
 */
export type FireOutcome =
  | "running"
  | "success"
  | "failed"
  | "signalled"
  | "skipped"
  | "interrupted";

/**
 * The fields an ended fire adds to its history row: what the child reported, in the
 * one shape both sides use. A new field is stated here, supplied once in the ending
 * dispatch's mapping, and read off the record — never copied from shape to shape
 * (ticket #74).
 */
export interface FireEnding {
  /** Epoch milliseconds the child process ended; absent while it runs or was skipped. */
  endedAt?: number;
  /** Process exit code; null when a signal ended the child. */
  exitCode?: number | null;
  /** Milliseconds from start to end of the child process. */
  durationMs?: number;
  /** Bytes the child wrote to its output file. */
  outputBytes?: number;
  /** Why the fire failed to start, when the process never ran. */
  error?: string;
}

/** How one fire of a cmd loop ended, as the loop's history keeps it. */
export interface FireRecord extends FireEnding {
  /**
   * One-based fire number of the schedule, the same number the child process
   * carries. A fire started by hand is numbered from the negative side (`-1` is
   * the first): it takes no number from the schedule and the strip leaves it out
   * (ADR-0018).
   */
  readonly fire: number;
  /** Epoch milliseconds the pump handled the fire. */
  readonly at: number;
  /** Epoch milliseconds the child process started; absent for a skipped fire. */
  startedAt?: number;
  outcome: FireOutcome;
  /** The child process task id; absent for a skipped fire and before a start returns. */
  taskId?: string;
}

/**
 * A cheap gate on a prompt loop's fire (ADR-0033, ADR-0035). Two shapes ship — a
 * path that must exist, and a command whose exit code decides — and the shape is
 * the key being present rather than a `type` field, the way a subscriber is
 * recognised by `notifyExitCodes` (ADR-0018).
 */
export type LoopGuard = PathGuard | GuardCommand;

/** The gate that waits for a file or directory to appear (ADR-0033). */
export interface PathGuard {
  /** The path that must exist; absolute, a relative one having been resolved at create. */
  readonly path: string;
}

/**
 * The gate that asks the system instead of the file system (ADR-0035): a fire
 * wakes the model only when the command exits with one of `notifyExitCodes`.
 * Its output is a file, not a task: the gate is not a unit of work.
 */
export interface GuardCommand {
  /** Shell command run in the session directory before the fire may wake the model. */
  readonly command: string;
  /** Exit codes that mean "there is something to do"; any other code refuses the fire. */
  readonly notifyExitCodes: readonly number[];
  /** Hard cap on one run; absent means the plugin's default. */
  readonly timeoutSeconds?: number;
}

/** Why one due fire of a guarded prompt loop did not wake the model (ADR-0033). */
export interface GuardRefusal {
  /** Epoch milliseconds the pump found the gate closed. */
  readonly at: number;
  /** What the gate said: the path that is missing, or the error that hid it. */
  readonly reason: string;
}

/** One line naming a gate's condition, for a panel fact and a tool reply alike (ADR-0035). */
export function guardText(guard: LoopGuard): string {
  return "path" in guard ? guard.path : `command ${guard.command}`;
}

/**
 * Fields a loop keeps whatever it fires. The scheduler only sees this shape, so
 * an prompt loop and a cmd loop share one pump, one pause/resume/complete set of
 * transitions and one fire counter.
 */
export interface LoopBase extends TaskBase {
  /**
   * Raw schedule expression, kept verbatim for listings (ADR-0006). `pretty_task_loop_update`
   * rewrites it in place when the user retunes the loop.
   */
  schedule: string;
  /** Stop after this many fires; absent means no fire-count limit. */
  readonly maxFires?: number;
  /** Epoch milliseconds after which the schedule stops; absent means no deadline. */
  readonly expiresAt?: number;
  /** Fires handled so far, skipped ones included: the next fire number is this + 1. */
  fires: number;
  /** Epoch milliseconds of the next fire; absent when paused or finished. */
  nextFireAt?: number;
  /** Epoch milliseconds of the most recent fire. */
  lastFireAt?: number;
  /**
   * Due fires that were not started, the cmd-loop overlap policy: the previous
   * fire was still running, so this one was skipped rather than queued.
   */
  missedFires?: number;
  /** Consecutive failed fires; drives the schedule's failure backoff and resets on success. */
  consecutiveFailures?: number;
}
/**
 * What a loop that wakes the assistant keeps: the prompt it reads, the gate that
 * must pass and the turns it woke. Prompt loops and event loops share this shape
 * so prompt paths, gate checks and iteration history cannot drift apart between
 * them (ADR-0036).
 */
export interface PromptLedLoop {
  /**
   * The text the loop was created with: the seed a fire writes back when the
   * prompt file cannot be read, never the text a fire sends (ADR-0024) — the file
   * is what the model receives.
   */
  readonly prompt: string;
  /**
   * Why the last fire could not read the prompt file, cleared once it reads
   * cleanly again. Kept on the record so the panel can show a stale file.
   * Mutable on purpose — the pump rewrites it on every fire, and replacing the
   * record would race the schedule.
   */
  promptWarning?: string;

  /**
   * The gate a fire must pass before it wakes the model (ADR-0033, ADR-0035).
   * Absent means every due fire wakes it, which is what a prompt loop did before
   * the field existed. Mutable on purpose — an update replaces the gate in place.
   */
  guard?: LoopGuard;
  /** Due fires the gate refused in a row, cleared by the next fire that passes. */
  consecutiveRefusals?: number;
  /** The most recent refusal, cleared with the streak so the two never disagree. */
  lastGuardRefusal?: GuardRefusal;
  /**
   * The turns this loop woke, oldest first, each a child record and never a
   * task of its own (ADR-0002). Capped by ITERATION_HISTORY_LIMIT.
   */
  iterations: Iteration[];
  /** Iterations the history cap dropped; non-zero means the loop's list is truncated. */
  droppedIterations?: number;
  /**
   * What the provider said when it last gave up on a fire's turn (ticket #46).
   * `error` above is the schedule's own stop reason, so a turn that failed needs
   * a field of its own; a turn that finished clears it.
   */
  lastError?: string;
  /** Epoch ms of that failed turn, cleared with it. */
  lastFailureAt?: number;
}

/**
 * An prompt loop: a schedule that wakes the assistant with a stored prompt
 * (ADR-0001). It owns no command and no output file: a fire is a message, and
 * what the resulting turn does is recorded as an Iteration.
 */
export interface PromptLoopTask extends LoopBase, PromptLedLoop {
  readonly kind: "prompt-loop";
}

/**
 * An event loop: a standing listener on a wake source (ADR-0036, ADR-0056). It
 * has no schedule and no command — a signal from its source wakes the assistant
 * with the stored prompt. `listening` is the user's intent and survives restarts;
 * whether a source is actually armed is runtime state, not part of the record.
 */
export interface EventLoopTask extends Omit<LoopBase, "schedule">, PromptLedLoop {
  readonly kind: "event-loop";
  /** The wake source this loop listens to, by catalogue name; no per-trigger key (ADR-0056). */
  readonly trigger: { readonly source: string };
  /**
   * Canonical non-secret JSON selector of one source instance (ADR-0059).
   * Absent means the source's no-params instance; explicit `{}` is distinct.
   */
  readonly params?: Record<string, unknown>;
  /**
   * Absolute path of the `<stem>.autostart.json` that created this loop
   * (ADR-0070). Absent for a loop the user made by hand; the runtime matches it
   * on session attach and source reload to keep exactly one loop per declaration.
   */
  readonly autoStartFile?: string;
  /** Whether the user asked the loop to listen; arming is separate runtime state (ADR-0036). */
  listening: boolean;
  /** Most recent accepted event keys, oldest first (ADR-0056); bounded by WAKE_DEDUPE_LIMIT. */
  dedupeWindow?: string[];
  /**
   * Keys that arrived while the loop could not fire, newest last and capped at
   * WAKE_PENDING_KEY_LIMIT. `pendingWakeCount` is every accepted event in that
   * suspend window, including the ones whose keys no longer fit (ADR-0056).
   */
  pendingWakeKeys?: string[];
  pendingWakeCount?: number;
  /** Epoch ms of the newest accepted event, whether it fired or was suspended. */
  lastEventAt?: number;
  /** Count of manual `loop_fire` probes, kept apart from real event wakes. */
  manualFires?: number;
}

/**
 * A cmd loop: a schedule that runs one command in the background on every fire
 * (ADR-0014). Each fire is an ordinary process task with `parentId` pointing
 * back here, so the process supervisor owns spawning, output files, caps and
 * kills; the loop only owns the schedule and the fire history.
 */
export interface CmdLoopTask extends LoopBase {
  readonly kind: "cmd-loop";
  /** Command line started on every fire, through the same path as `pretty_task_bg_run`. */
  readonly command: string;
  /** Working directory override; the fire resolves it against the session's cwd. */
  readonly cwd?: string;
  /** Extra environment variables merged over the process environment. */
  readonly env?: Record<string, string>;
  /** Send a notice when a fire exits non-zero; absent means on, the tool's default. */
  readonly wakeOnFailure?: boolean;
  /**
   * Exit codes that mean "the check has something to report" rather than "the
   * loop is broken" (ADR-0018). A fire with one of them is recorded as
   * `signalled`: it wakes once, keeps its schedule and does not back off. Its
   * presence is what makes the loop a subscriber; there is no separate mode field.
   */
  readonly notifyExitCodes?: readonly number[];
  /** Set while a signal is outstanding; a repeated signal at the same condition stays silent. */
  signalRaised?: boolean;
  /** Epoch milliseconds the outstanding signal was raised, so a listing can say since when. */
  signalRaisedAt?: number;
  /** Fires started by hand so far; they are numbered `-1`, `-2`, … and take no schedule slot. */
  manualFires?: number;
  /**
   * The most recent fires, oldest first, capped by FIRE_HISTORY_LIMIT. The three
   * newest feed the row's strip; the whole list feeds the expansion (ADR-0015).
   */
  fireHistory: FireRecord[];
  /** Exit code of the most recent fire that ran; absent when none has ended. */
  lastExitCode?: number | null;
  /** Output file of the most recent fire, so the loop row can point at it. */
  lastOutputPath?: string;
  /** Bytes the most recent fire wrote; the loop row shows the size. */
  lastOutputBytes?: number;
}

/**
 * A chain: a queue of process steps that run one at a time, in order (ADR-0013).
 *
 * It is a Task, not a separate record type, so it is stored, listed and stopped
 * through the same seams as everything else. It holds ids rather than copies:
 * each step is an ordinary process task with `parentId` pointing back here, so
 * its output, status and exit code stay readable through `pretty_task_bg_status`, `pretty_task_bg_logs`
 * and `pretty_task_bg_wait` (ADR-0014). A chain owns no command and no output file — the
 * steps hold both.
 */
export interface ChainTask extends TaskBase {
  readonly kind: "chain";
  /**
   * The queue, in run order, as task ids. Only `process` steps are queued: a
   * loop brings its own clock, and two clocks behind one queue cannot be
   * ordered (ADR-0013). Ids, never copies, so a step's record stays the one
   * source of its output.
   */
  steps: string[];
  /**
   * The slot the chain is working on: the step that is running, or the step
   * that will run when the current one ends. Equal to `steps.length` once the
   * queue has run out, which is what makes a finished chain `completed`.
   */
  cursor: number;
  /**
   * Present exactly when the chain was killed, naming who asked. A chain the user
   * stops is ended the way a killed process is — its own steps say where it stopped
   * (`stopped`) and what it had already got through.
   */
  killReason?: KillReason;
}

/** How many fires a cmd loop keeps; older ones are counted but no longer listed. */
export const FIRE_HISTORY_LIMIT = 50;

/** One tracked unit of work: a process task, a loop or a chain, never a second list. */
export type Task = ProcessTask | PromptLoopTask | CmdLoopTask | ChainTask | EventLoopTask;
