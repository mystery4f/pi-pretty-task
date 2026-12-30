/**
 * The loop arms: a prompt loop, a command loop and an event loop.
 *
 * Prompt and command loops share the schedule fields, which is why they live in
 * one module: a command loop cannot drift from the schedule rules a prompt loop
 * already follows. What each one records on top of the schedule is its own
 * history — turns for prompt-led loops, fires for a command loop — and a restart
 * ends the in-flight one on all of them. The event loop has no schedule but shares
 * the prompt-led shape with a prompt loop (ADR-0036, ADR-0056).
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { normalizeWakeParams } from "../../sources/params.js";
import type { TaskKindRecord } from "../base/kind.js";
import type { CmdLoopTask, EventLoopTask, FireRecord, PromptLoopTask } from "../base/task.js";
import { isCount, isFiniteNumber, isObject } from "../base/validate.js";
import type {
  Iteration,
  IterationCall,
  IterationCallStatus,
  IterationRetry,
  IterationStatus,
  TurnOutcome,
} from "./iteration.js";

const ITERATION_STATUSES: readonly IterationStatus[] = [
  "running",
  "completed",
  "aborted",
  "interrupted",
];

const TURN_OUTCOMES: readonly TurnOutcome[] = ["failed", "healthy", "aborted", "unobserved"];

const ITERATION_CALL_STATUSES: readonly IterationCallStatus[] = [
  "running",
  "completed",
  "failed",
  "aborted",
  "interrupted",
];

const FIRE_OUTCOMES: readonly FireRecord["outcome"][] = [
  "running",
  "success",
  "failed",
  "skipped",
  "interrupted",
];

/**
 * The fields every loop arm shares, schedule aside. A command loop cannot drift
 * from the rules a prompt loop already follows, and an event loop keeps the same
 * counters even though it has no schedule. The schedule check is separate because
 * only scheduled loops carry one.
 */
function hasSharedLoopFields(value: Record<string, unknown>): boolean {
  if (!isCount(value.fires)) return false;
  if (value.maxFires !== undefined && (!isCount(value.maxFires) || value.maxFires < 1))
    return false;
  if (value.nextFireAt !== undefined && !isFiniteNumber(value.nextFireAt)) return false;
  if (value.lastFireAt !== undefined && !isFiniteNumber(value.lastFireAt)) return false;
  if (value.expiresAt !== undefined && !isFiniteNumber(value.expiresAt)) return false;
  if (value.missedFires !== undefined && !isCount(value.missedFires)) return false;
  if (value.consecutiveFailures !== undefined && !isCount(value.consecutiveFailures)) return false;
  if (value.error !== undefined && typeof value.error !== "string") return false;
  return true;
}

/** A scheduled loop must name its schedule; the shared loop fields come on top. */
function hasLoopFields(value: Record<string, unknown>): boolean {
  if (typeof value.schedule !== "string" || value.schedule.trim().length === 0) return false;
  return hasSharedLoopFields(value);
}

/**
 * The iteration list of a loop record. A record written before iterations
 * existed has no list and reads as empty; anything else is checked as strictly as
 * the rest of the file, because an iteration with a broken call list is
 * corruption rather than an older generation.
 */
function parseIterations(value: unknown): Iteration[] | undefined {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return undefined;
  const iterations: Iteration[] = [];
  for (const entry of value) {
    const iteration = parseIteration(entry);
    if (iteration === undefined) return undefined;
    iterations.push(iteration);
  }
  return iterations;
}

function parseIteration(value: unknown): Iteration | undefined {
  if (!isObject(value)) return undefined;
  if (typeof value.fire !== "number" || !Number.isInteger(value.fire) || value.fire < 1) {
    return undefined;
  }
  if (!isFiniteNumber(value.startedAt)) return undefined;
  if (value.endedAt !== undefined && !isFiniteNumber(value.endedAt)) return undefined;
  if (!ITERATION_STATUSES.some((status) => status === value.status)) return undefined;
  if (
    typeof value.droppedCalls !== "number" ||
    !Number.isInteger(value.droppedCalls) ||
    value.droppedCalls < 0
  ) {
    return undefined;
  }
  if (!Array.isArray(value.calls)) return undefined;
  const calls: IterationCall[] = [];
  for (const entry of value.calls) {
    const call = parseIterationCall(entry);
    if (call === undefined) return undefined;
    calls.push(call);
  }
  // The retry is written only while a turn is open, so its absence is the normal
  // read: a record the process stopped writing still has a valid turn record.
  const retry = value.retry === undefined ? undefined : parseIterationRetry(value.retry);
  if (value.retry !== undefined && retry === undefined) return undefined;
  // The end is written when the turn closes, so an absent one reads as a record
  // from before the field existed — or one the process died on while it was open
  // (interrupted); a word outside the vocabulary is corruption, and the whole
  // document is refused (ticket #53).
  const end = value.end === undefined ? undefined : parseTurnOutcome(value.end);
  if (value.end !== undefined && end === undefined) return undefined;
  // SAFETY: the iteration's own fields, its retry and end and every call were
  // parsed above.
  return {
    ...value,
    calls,
    ...(retry === undefined ? {} : { retry }),
    ...(end === undefined ? {} : { end }),
  } as unknown as Iteration;
}

function parseIterationCall(value: unknown): IterationCall | undefined {
  if (!isObject(value)) return undefined;
  if (typeof value.id !== "string" || value.id.length === 0) return undefined;
  if (typeof value.tool !== "string" || value.tool.length === 0) return undefined;
  if (typeof value.subject !== "string") return undefined;
  if (!isFiniteNumber(value.startedAt)) return undefined;
  if (value.endedAt !== undefined && !isFiniteNumber(value.endedAt)) return undefined;
  if (value.durationMs !== undefined && !isFiniteNumber(value.durationMs)) return undefined;
  if (value.error !== undefined && typeof value.error !== "string") return undefined;
  if (!ITERATION_CALL_STATUSES.some((status) => status === value.status)) return undefined;
  // SAFETY: every field and the status of an IterationCall was checked above.
  return value as unknown as IterationCall;
}

/**
 * The provider retry a turn was on. Attempt counts are whole numbers from one:
 * `0/3` is corruption rather than an older generation, because no writer could
 * produce it. The status is whatever the provider named, so it stays free text.
 */
function parseIterationRetry(value: unknown): IterationRetry | undefined {
  if (!isObject(value)) return undefined;
  if (typeof value.attempt !== "number" || !Number.isInteger(value.attempt)) return undefined;
  if (value.attempt < 1) return undefined;
  if (typeof value.maxAttempts !== "number" || !Number.isInteger(value.maxAttempts)) {
    return undefined;
  }
  if (value.maxAttempts < 1) return undefined;
  if (value.status !== undefined && typeof value.status !== "string") return undefined;
  // SAFETY: both counts and the optional status were checked above.
  return value as unknown as IterationRetry;
}

/**
 * The end a settle recorded on the turn (ticket #53). The field is written once,
 * when the turn closes, so an absent one is an older generation; a word outside
 * the vocabulary is corruption, because no writer could produce it.
 */
function parseTurnOutcome(value: unknown): TurnOutcome | undefined {
  return TURN_OUTCOMES.find((outcome) => outcome === value);
}

/**
 * The fire history of a cmd loop. A record written before the history existed
 * reads as empty; anything malformed invalidates the generation like the rest.
 */
function parseFireHistory(value: unknown): FireRecord[] | undefined {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return undefined;
  const fires: FireRecord[] = [];
  for (const entry of value) {
    if (!isObject(entry)) return undefined;
    if (!isCount(entry.fire) || entry.fire < 1) return undefined;
    if (!isFiniteNumber(entry.at)) return undefined;
    if (entry.startedAt !== undefined && !isFiniteNumber(entry.startedAt)) return undefined;
    if (entry.endedAt !== undefined && !isFiniteNumber(entry.endedAt)) return undefined;
    if (!FIRE_OUTCOMES.some((outcome) => outcome === entry.outcome)) return undefined;
    if (
      entry.exitCode !== undefined &&
      entry.exitCode !== null &&
      typeof entry.exitCode !== "number"
    ) {
      return undefined;
    }
    if (entry.durationMs !== undefined && !isFiniteNumber(entry.durationMs)) return undefined;
    if (entry.outputBytes !== undefined && !isCount(entry.outputBytes)) return undefined;
    if (entry.taskId !== undefined && typeof entry.taskId !== "string") return undefined;
    if (entry.error !== undefined && typeof entry.error !== "string") return undefined;
    // SAFETY: every field of a FireRecord was checked one by one above.
    fires.push(entry as unknown as FireRecord);
  }
  return fires;
}

/**
 * An iteration that still says `running` cannot: the turn that opened it ended
 * with the process that recorded it, since nothing re-attaches to a session.
 * Marking it `interrupted`, and stopping the calls it left running, keeps a
 * reader from seeing work that can never finish.
 */
function interruptIterations<T extends PromptLoopTask | EventLoopTask>(task: T, at: number): T {
  if (!task.iterations.some((iteration) => iteration.status === "running")) return task;
  const iterations = task.iterations.map((iteration) => {
    if (iteration.status !== "running") return iteration;
    return {
      ...iteration,
      status: "interrupted" as const,
      endedAt: at,
      calls: iteration.calls.map((call) =>
        call.status === "running"
          ? {
              ...call,
              status: "interrupted" as const,
              endedAt: at,
              durationMs: Math.max(0, at - call.startedAt),
            }
          : call,
      ),
    };
  });
  // The interrupted turns ended with this restart: that is the loop's newest
  // change, so its row moves up like any other ending (ADR-0010).
  return { ...task, updatedAt: at, iterations } as T;
}

/**
 * A cmd loop survives a restart: its schedule belongs to no process, so it
 * keeps running and fires again. The fire that was in flight does not — the
 * child process is gone with the old pi process (its own record is interrupted
 * by the process arm), so the loop's copy of that fire is marked interrupted
 * and is never resumed. Marking it ends a fire, so the loop's recency moves.
 */
function interruptFires(task: CmdLoopTask, at: number): CmdLoopTask {
  if (!task.fireHistory.some((fire) => fire.outcome === "running")) return task;
  const fireHistory = task.fireHistory.map((fire) => {
    if (fire.outcome !== "running") return fire;
    return {
      ...fire,
      outcome: "interrupted" as const,
      endedAt: at,
      durationMs: Math.max(0, at - (fire.startedAt ?? at)),
    };
  });
  return { ...task, updatedAt: at, fireHistory };
}

/**
 * A gate is one of the two shapes the runtime writes (ADR-0033, ADR-0035), and
 * its fields must survive a restart in the shape the pump evaluates. Unknown
 * extra fields are kept by the spread like every other record.
 */
function isValidGuard(value: unknown): boolean {
  if (!isObject(value)) return false;
  const hasPath = value.path !== undefined;
  const hasCommand = value.command !== undefined;
  if (hasPath === hasCommand) return false;
  if (hasPath) return typeof value.path === "string" && value.path.length > 0;
  if (typeof value.command !== "string" || value.command.length === 0) return false;
  if (!Array.isArray(value.notifyExitCodes) || value.notifyExitCodes.length === 0) return false;
  if (!value.notifyExitCodes.every((code) => isCount(code))) return false;
  if (
    value.timeoutSeconds !== undefined &&
    (!isCount(value.timeoutSeconds) || value.timeoutSeconds < 1)
  ) {
    return false;
  }
  return true;
}

/** The last refusal a gate left on the record. */
function isValidGuardRefusal(value: unknown): boolean {
  return isObject(value) && isFiniteNumber(value.at) && typeof value.reason === "string";
}

/**
 * The fields prompt loops and event loops share (PromptLedLoop). Both decoders
 * call this one check so the prompt, gate and turn-history rules cannot drift.
 */
function parsePromptLed(value: Record<string, unknown>): { iterations: Iteration[] } | undefined {
  if (typeof value.prompt !== "string" || value.prompt.trim().length === 0) return undefined;
  if (value.promptWarning !== undefined && typeof value.promptWarning !== "string") {
    return undefined;
  }
  if (value.guard !== undefined && !isValidGuard(value.guard)) return undefined;
  if (value.consecutiveRefusals !== undefined && !isCount(value.consecutiveRefusals)) {
    return undefined;
  }
  if (value.lastGuardRefusal !== undefined && !isValidGuardRefusal(value.lastGuardRefusal)) {
    return undefined;
  }
  const iterations = parseIterations(value.iterations);
  if (iterations === undefined) return undefined;
  if (value.droppedIterations !== undefined && !isCount(value.droppedIterations)) return undefined;
  // The last turn the provider gave up on (ticket #46). A record written before
  // a turn could fail has neither field, so both are optional and checked here.
  if (value.lastError !== undefined && typeof value.lastError !== "string") return undefined;
  if (value.lastFailureAt !== undefined && !isFiniteNumber(value.lastFailureAt)) return undefined;
  return { iterations };
}

export const promptLoopKind: TaskKindRecord = {
  kind: "prompt-loop",

  decode(value, updatedAt) {
    if (!hasLoopFields(value)) return undefined;
    const led = parsePromptLed(value);
    if (led === undefined) return undefined;
    // SAFETY: the loop fields a prompt loop needs were checked above.
    return {
      ...value,
      kind: "prompt-loop",
      updatedAt,
      iterations: led.iterations,
    } as unknown as PromptLoopTask;
  },

  repair(record, at) {
    if (record.kind !== "prompt-loop") return record;
    return interruptIterations(record, at);
  },
};

export const eventLoopKind: TaskKindRecord = {
  kind: "event-loop",

  decode(value, updatedAt) {
    if (!hasSharedLoopFields(value)) return undefined;
    // An event loop has no schedule (ADR-0036); a schedule field is corruption.
    if (value.schedule !== undefined) return undefined;
    const led = parsePromptLed(value);
    if (led === undefined) return undefined;
    if (!isObject(value.trigger)) return undefined;
    // ADR-0056 removed the per-trigger key: only the source names the wake source.
    if (value.trigger.key !== undefined) return undefined;
    const source = value.trigger.source;
    if (typeof source !== "string" || source.trim().length === 0) return undefined;
    let params: Record<string, unknown> | undefined;
    if (value.params !== undefined) {
      const normalized = normalizeWakeParams(value.params);
      if (!normalized.ok) return undefined;
      params = normalized.params;
    }
    if (value.listening !== undefined && typeof value.listening !== "boolean") return undefined;
    if (value.autoStartFile !== undefined && typeof value.autoStartFile !== "string") {
      return undefined;
    }
    if (value.dedupeWindow !== undefined) {
      if (!Array.isArray(value.dedupeWindow)) return undefined;
      if (!value.dedupeWindow.every((key) => typeof key === "string")) return undefined;
    }
    if (value.pendingWakeKeys !== undefined) {
      if (!Array.isArray(value.pendingWakeKeys)) return undefined;
      if (!value.pendingWakeKeys.every((key) => typeof key === "string")) return undefined;
    }
    if (value.pendingWakeCount !== undefined && !isCount(value.pendingWakeCount)) return undefined;
    if (value.lastEventAt !== undefined && !isFiniteNumber(value.lastEventAt)) return undefined;
    if (value.manualFires !== undefined && !isCount(value.manualFires)) return undefined;
    // SAFETY: the shared loop and prompt-led fields, trigger source and listening
    // flag were checked above.
    return {
      ...value,
      kind: "event-loop",
      trigger: { source },
      ...(params === undefined ? {} : { params }),
      listening: value.listening ?? false,
      updatedAt,
      iterations: led.iterations,
    } as unknown as EventLoopTask;
  },

  repair(record, at) {
    if (record.kind !== "event-loop") return record;
    return interruptIterations(record, at);
  },
};

export const cmdLoopKind: TaskKindRecord = {
  kind: "cmd-loop",

  decode(value, updatedAt) {
    if (!hasLoopFields(value)) return undefined;
    if (typeof value.command !== "string" || value.command.trim().length === 0) return undefined;
    if (value.cwd !== undefined && typeof value.cwd !== "string") return undefined;
    if (value.env !== undefined) {
      if (!isObject(value.env)) return undefined;
      for (const entry of Object.values(value.env)) {
        if (typeof entry !== "string") return undefined;
      }
    }
    if (value.wakeOnFailure !== undefined && typeof value.wakeOnFailure !== "boolean") {
      return undefined;
    }
    const fireHistory = parseFireHistory(value.fireHistory);
    if (fireHistory === undefined) return undefined;
    if (
      value.lastExitCode !== undefined &&
      value.lastExitCode !== null &&
      typeof value.lastExitCode !== "number"
    ) {
      return undefined;
    }
    if (value.lastOutputPath !== undefined && typeof value.lastOutputPath !== "string") {
      return undefined;
    }
    if (value.lastOutputBytes !== undefined && !isCount(value.lastOutputBytes)) return undefined;
    // SAFETY: the loop fields a command loop needs were checked above.
    return { ...value, kind: "cmd-loop", updatedAt, fireHistory } as unknown as CmdLoopTask;
  },

  repair(record, at) {
    if (record.kind !== "cmd-loop") return record;
    return interruptFires(record, at);
  },
};
