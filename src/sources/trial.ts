/**
 * Bounded trial of one wake source (ADR-0061): re-reads the file, applies the
 * current trust and shape checks, runs the factory with a fresh context, binds
 * an in-memory cursor and reports emitted keys without touching the real
 * EventRuntime, loop records, dedupe windows or persisted source state.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { checkWakeSourceFile, readWakeSourceText } from "./check.js";
import {
  DEFAULT_WAKE_SOURCE_TIMERS,
  WakeSourceContextController,
  type WakeSourceTimers,
} from "./context.js";
import {
  checkSourceShape,
  isPromiseLike,
  normalizeWakeEvent,
  type WakeEmit,
  type WakeEvent,
  type WakeSource,
  type WakeSourceContext,
  type WakeSourceLayer,
} from "./contract.js";
import { wakeSourceTrustFile } from "./loader.js";
import { WAKE_SOURCE_STATE_VERSION, type WakeSourceStateStore } from "./state.js";
import { readSourceTrust } from "./trust.js";

export const WAKE_SOURCE_TRIAL_MAX_EVENTS = 50;
export const WAKE_SOURCE_TRIAL_MAX_LOG_LINES = 20;
export const WAKE_SOURCE_TRIAL_MAX_NOTIFY_LINES = 20;
export const WAKE_SOURCE_TRIAL_STOP_TIMEOUT_MS = 5000;

export interface WakeSourceTrialBuiltin {
  readonly factory: (ctx: WakeSourceContext) => WakeSource;
  readonly dir: string;
}

export interface WakeSourceTrialOptions {
  readonly layer: WakeSourceLayer;
  readonly id: string;
  readonly file?: string;
  readonly builtin?: WakeSourceTrialBuiltin;
  readonly agentDir: string;
  readonly trustFile?: string;
  readonly durationMs: number;
  readonly now?: () => number;
  readonly timers?: WakeSourceTimers;
  readonly importModule?: (url: string) => Promise<unknown>;
  readonly readTextFile?: (file: string) => Promise<string>;
  readonly cacheBust?: string;
  readonly stopTimeoutMs?: number;
}

export interface WakeSourceTrialFailure {
  readonly ok: false;
  readonly layer: WakeSourceLayer;
  readonly id: string;
  readonly file?: string;
  readonly hash?: string;
  readonly code: string;
  readonly reason: string;
}

export type WakeSourceTrialEnd = "timeout" | "returned" | "watch-failed";

export interface WakeSourceTrialSuccess {
  readonly ok: true;
  readonly layer: WakeSourceLayer;
  readonly id: string;
  readonly file?: string;
  readonly describe?: string;
  readonly hash?: string;
  readonly events: readonly WakeEvent[];
  readonly eventCount: number;
  readonly logs: readonly string[];
  readonly logCount: number;
  readonly notifies: readonly string[];
  readonly notifyCount: number;
  readonly end: WakeSourceTrialEnd;
  readonly watchError?: string;
  readonly stopError?: string;
  readonly stopTimedOut: boolean;
  readonly durationMs: number;
}

export type WakeSourceTrialResult = WakeSourceTrialFailure | WakeSourceTrialSuccess;

interface WatchOutcome {
  readonly kind: WakeSourceTrialEnd;
  readonly message?: string;
}

class TrialStateStore implements WakeSourceStateStore {
  private value: unknown = undefined;

  load(): Promise<void> {
    return Promise.resolve();
  }

  get(): unknown {
    return this.value;
  }

  set(value: unknown): void {
    // Match the real store's validation: an unserializable value throws before
    // the memory cursor changes.
    JSON.stringify({ version: WAKE_SOURCE_STATE_VERSION, value });
    this.value = value;
  }

  flush(): Promise<void> {
    return Promise.resolve();
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

let trialSequence = 0;

function nextTrialCacheBust(): string {
  trialSequence += 1;
  return `trial-${Date.now().toString(36)}-${String(trialSequence)}`;
}

type StopOutcome =
  | { readonly kind: "ok" }
  | { readonly kind: "error"; readonly message: string }
  | { readonly kind: "timeout" };

async function waitForStop(
  result: PromiseLike<unknown>,
  timers: WakeSourceTimers,
  timeoutMs: number,
): Promise<StopOutcome> {
  return await new Promise<StopOutcome>((resolve) => {
    let done = false;
    const timer = timers.setTimeout(() => {
      if (done) return;
      done = true;
      resolve({ kind: "timeout" });
    }, timeoutMs);
    Promise.resolve(result).then(
      () => {
        if (done) return;
        done = true;
        timers.clearTimeout(timer);
        resolve({ kind: "ok" });
      },
      (error: unknown) => {
        if (done) return;
        done = true;
        timers.clearTimeout(timer);
        resolve({ kind: "error", message: errorMessage(error) });
      },
    );
  });
}

/** Run one isolated, bounded trial and always clean up its temporary context. */
export async function runWakeSourceTrial(
  options: WakeSourceTrialOptions,
): Promise<WakeSourceTrialResult> {
  const now = options.now ?? Date.now;
  const timers = options.timers ?? DEFAULT_WAKE_SOURCE_TIMERS;
  const stopTimeoutMs = options.stopTimeoutMs ?? WAKE_SOURCE_TRIAL_STOP_TIMEOUT_MS;

  let active = true;
  const events: WakeEvent[] = [];
  let eventCount = 0;
  const logs: string[] = [];
  let logCount = 0;
  const notifies: string[] = [];
  let notifyCount = 0;
  const log = (message: string): void => {
    if (!active) return;
    logCount += 1;
    if (logs.length < WAKE_SOURCE_TRIAL_MAX_LOG_LINES) logs.push(message);
  };
  const notify = (message: string): void => {
    if (!active) return;
    notifyCount += 1;
    if (notifies.length < WAKE_SOURCE_TRIAL_MAX_NOTIFY_LINES) notifies.push(message);
  };

  const fail = (code: string, reason: string, hash?: string): WakeSourceTrialFailure => ({
    ok: false,
    layer: options.layer,
    id: options.id,
    ...(options.file === undefined ? {} : { file: options.file }),
    ...(hash === undefined ? {} : { hash }),
    code,
    reason,
  });

  let source: WakeSource;
  let context: WakeSourceContextController;
  let hash: string | undefined;

  if (options.builtin !== undefined) {
    context = new WakeSourceContextController({
      dir: options.builtin.dir,
      now,
      log,
      notify,
      timers,
    });
    let produced: unknown;
    try {
      produced = options.builtin.factory(context.ctx);
    } catch (error) {
      context.dispose();
      return fail(
        "factory-failed",
        `built-in ${options.id} factory failed: ${errorMessage(error)}`,
      );
    }
    const shape = checkSourceShape(produced);
    if (!shape.ok) {
      context.dispose();
      return fail("invalid-shape", shape.reason);
    }
    source = shape.source;
    if (source.id !== options.id) {
      context.dispose();
      return fail("id-changed", `source declares id "${source.id}" instead of "${options.id}"`);
    }
  } else {
    if (options.layer === "builtin") {
      return fail("missing-source", `built-in source "${options.id}" is not available for a trial`);
    }
    if (options.file === undefined) {
      return fail("read-failed", "source has no file path");
    }
    const trustFile = options.trustFile ?? wakeSourceTrustFile(options.agentDir);
    let trustMap: ReadonlyMap<string, string>;
    try {
      trustMap = await readSourceTrust(trustFile);
    } catch {
      trustMap = new Map();
    }
    const checked = await checkWakeSourceFile({
      layer: options.layer,
      file: options.file,
      trustMap,
      now,
      log,
      notify,
      timers,
      importModule: options.importModule ?? (async (url: string) => (await import(url)) as unknown),
      readTextFile: options.readTextFile ?? readWakeSourceText,
      cacheBust: options.cacheBust ?? nextTrialCacheBust(),
    });
    if (checked.source === undefined || checked.context === undefined) {
      active = false;
      return fail(
        checked.code ?? "invalid-shape",
        checked.reason ?? "source check failed",
        checked.hash,
      );
    }
    source = checked.source;
    context = checked.context;
    hash = checked.hash;
    if (source.id !== options.id) {
      context.dispose();
      active = false;
      return fail(
        "id-changed",
        `source now declares id "${source.id}" instead of "${options.id}"`,
        hash,
      );
    }
  }

  context.bind(new TrialStateStore());
  const startedAt = now();
  const emit: WakeEmit = (input) => {
    if (!active) return;
    const event = normalizeWakeEvent(input, now());
    if (event === undefined) return;
    eventCount += 1;
    if (events.length < WAKE_SOURCE_TRIAL_MAX_EVENTS) events.push(event);
  };

  let settle: (outcome: WatchOutcome) => void = () => undefined;
  let settled = false;
  const outcomePromise = new Promise<WatchOutcome>((resolve) => {
    settle = (outcome) => {
      if (settled) return;
      settled = true;
      resolve(outcome);
    };
  });
  const timeoutTimer = timers.setTimeout(
    () => {
      settle({ kind: "timeout" });
    },
    Math.max(0, options.durationMs),
  );

  let watchError: string | undefined;
  try {
    const result = source.watch(emit);
    if (isPromiseLike(result)) {
      Promise.resolve(result).then(
        () => settle({ kind: "returned" }),
        (error: unknown) => {
          watchError = errorMessage(error);
          settle({ kind: "watch-failed", message: watchError });
        },
      );
    }
    // A synchronous `watch()` normally only schedules ctx.poll() and returns;
    // keep the trial alive until its deadline. A returned promise settling
    // early is the explicit "watch finished" signal.
  } catch (error) {
    watchError = errorMessage(error);
    settle({ kind: "watch-failed", message: watchError });
  }

  const outcome = await outcomePromise;
  timers.clearTimeout(timeoutTimer);

  active = false;
  let stopError: string | undefined;
  let stopTimedOut = false;
  try {
    const stopResult = source.stop();
    if (isPromiseLike(stopResult)) {
      const stopped = await waitForStop(Promise.resolve(stopResult), timers, stopTimeoutMs);
      if (stopped.kind === "timeout") stopTimedOut = true;
      else if (stopped.kind === "error") stopError = stopped.message;
    }
  } catch (error) {
    stopError = errorMessage(error);
  } finally {
    context.disposeTimers();
    context.dispose();
  }

  return {
    ok: true,
    layer: options.layer,
    id: source.id,
    ...(options.file === undefined ? {} : { file: options.file }),
    ...(source.describe === undefined ? {} : { describe: source.describe }),
    ...(hash === undefined ? {} : { hash }),
    events,
    eventCount,
    logs,
    logCount,
    notifies,
    notifyCount,
    end: outcome.kind,
    ...(outcome.kind === "watch-failed"
      ? { watchError: outcome.message ?? watchError ?? "watch failed" }
      : {}),
    ...(stopError === undefined ? {} : { stopError }),
    stopTimedOut,
    durationMs: Math.max(0, now() - startedAt),
  };
}
