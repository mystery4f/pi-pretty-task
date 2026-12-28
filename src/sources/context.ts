/**
 * The `ctx` handed to one wake source (ADR-0056): the only door a source has to
 * the plugin. It carries `apiVersion`, the clock, logging, notifications,
 * `poll(intervalMs, tick)`, the source's own directory, its persisted state and
 * (for a params instance, ADR-0059) the frozen canonical `params`.
 *
 * The factory phase is guarded: `log`, `notify`, `poll` and `state` throw until
 * the factory has returned and its id is bound, so I/O cannot happen at load
 * time. `poll` schedules from a fixed cadence, skips a slot whose previous tick
 * is still running, backs off on failure, and clears its timers on dispose.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { isPromiseLike, type WakeSourceContext, type WakeSourceState } from "./contract.js";
import { freezeWakeParams, type WakeParams } from "./params.js";
import type { WakeSourceStateStore } from "./state.js";

/** Same failure backoff shape the loop scheduler uses: four doublings, one hour cap. */
const POLL_BACKOFF_DOUBLINGS = 4;
const MAX_POLL_BACKOFF_MS = 3_600_000;

/** Timer seam for tests; production uses the global timers, unref'd on Node. */
export interface WakeSourceTimers {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const DEFAULT_WAKE_SOURCE_TIMERS: WakeSourceTimers = {
  setTimeout(callback: () => void, ms: number): unknown {
    const handle = setTimeout(callback, ms);
    handle.unref?.();
    return handle;
  },
  clearTimeout(handle: unknown): void {
    clearTimeout(handle as NodeJS.Timeout);
  },
};

export interface WakeSourceContextOptions {
  /** Directory of the source file (or the project root for a built-in). */
  readonly dir: string;
  readonly now?: () => number;
  readonly log?: (message: string) => void;
  readonly notify?: (message: string) => void;
  readonly timers?: WakeSourceTimers;

  /** Canonical params object for a params instance; absent for the no-params one (ADR-0059). */
  readonly params?: Record<string, unknown>;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** One `ctx.poll` registration: a fixed-cadence tick with overlap skip and failure backoff. */
class WakePollRunner {
  private readonly intervalMs: number;
  private readonly tick: () => void | Promise<void>;
  private readonly timers: WakeSourceTimers;
  private readonly onError: (error: unknown) => void;
  private stopped = false;
  private running = false;
  private failures = 0;
  private hasTimer = false;
  private timer: unknown;

  constructor(options: {
    readonly intervalMs: number;
    readonly tick: () => void | Promise<void>;
    readonly timers: WakeSourceTimers;
    readonly onError: (error: unknown) => void;
  }) {
    this.intervalMs = options.intervalMs;
    this.tick = options.tick;
    this.timers = options.timers;
    this.onError = options.onError;
  }

  start(): void {
    this.schedule(this.intervalMs);
  }

  stop(): void {
    this.stopped = true;
    this.clearTimer();
  }

  private schedule(delayMs: number): void {
    if (this.stopped) return;
    this.clearTimer();
    this.hasTimer = true;
    this.timer = this.timers.setTimeout(() => {
      this.hasTimer = false;
      this.timer = undefined;
      this.onTimer();
    }, delayMs);
  }

  private clearTimer(): void {
    if (!this.hasTimer) return;
    this.timers.clearTimeout(this.timer);
    this.hasTimer = false;
    this.timer = undefined;
  }

  private onTimer(): void {
    if (this.stopped) return;
    if (this.running) {
      // The previous tick is still in flight: skip this slot, keep the cadence.
      this.schedule(this.intervalMs);
      return;
    }
    this.running = true;
    // Schedule the next slot from this tick's start; a failure replaces it.
    this.schedule(this.intervalMs);
    let result: void | Promise<void>;
    try {
      result = this.tick();
    } catch (error) {
      this.finish(false, error);
      return;
    }
    if (isPromiseLike(result)) {
      void Promise.resolve(result).then(
        () => this.finish(true),
        (error: unknown) => this.finish(false, error),
      );
      return;
    }
    this.finish(true);
  }

  private finish(ok: boolean, error?: unknown): void {
    this.running = false;
    if (this.stopped) return;
    if (ok) {
      this.failures = 0;
      return;
    }
    this.failures += 1;
    this.onError(error);
    const factor = 2 ** Math.min(this.failures, POLL_BACKOFF_DOUBLINGS);
    const delay = Math.min(this.intervalMs * factor, MAX_POLL_BACKOFF_MS);
    this.schedule(delay);
  }
}

/**
 * Owns the guarded `ctx` object for one source. The loader creates it, calls
 * the factory through {@link ctx} (factory phase), then {@link bind}s the
 * source's persisted state before `watch()` runs.
 */
export class WakeSourceContextController {
  readonly ctx: WakeSourceContext;
  readonly params?: WakeParams;
  private readonly nowFn: () => number;
  private readonly logSink: (message: string) => void;
  private readonly notifySink: (message: string) => void;
  private readonly timers: WakeSourceTimers;
  private phase: "factory" | "ready" | "closed" = "factory";
  private stateStore: WakeSourceStateStore | undefined;
  private readonly polls = new Set<WakePollRunner>();
  private acceptingPolls = true;

  constructor(options: WakeSourceContextOptions) {
    this.nowFn = options.now ?? Date.now;
    this.logSink = options.log ?? (() => undefined);
    this.notifySink = options.notify ?? (() => undefined);
    this.timers = options.timers ?? DEFAULT_WAKE_SOURCE_TIMERS;
    this.params = options.params === undefined ? undefined : freezeWakeParams(options.params);

    const state: WakeSourceState = Object.freeze({
      get: () => this.getState(),
      set: (value: unknown) => this.setState(value),
    });

    this.ctx = Object.freeze({
      apiVersion: 1,
      dir: options.dir,
      now: () => this.nowFn(),
      log: (message: string) => this.log(message),
      notify: (message: string) => this.notify(message),
      poll: (intervalMs: number, tick: () => void | Promise<void>) => this.poll(intervalMs, tick),
      state,
      ...(this.params === undefined ? {} : { params: this.params }),
    });
  }

  /** Bind the persisted state after the factory returned the source id. */
  bind(state: WakeSourceStateStore): void {
    if (this.phase !== "factory") throw new Error("wake source context is already bound");
    this.stateStore = state;
    this.phase = "ready";
  }

  /** Stop every poll timer; called when the source stops or reloads. */
  disposeTimers(): void {
    this.acceptingPolls = false;
    for (const poll of this.polls) poll.stop();
    this.polls.clear();
  }

  /** Stop timers and close the context; no further poll can be scheduled. */
  dispose(): void {
    this.disposeTimers();
    this.phase = "closed";
  }

  /** Wait for the newest state write to land. */
  async flushState(): Promise<void> {
    await this.stateStore?.flush();
  }

  /** Re-read persisted state, e.g. after the previous handle flushed its cursor. */
  async reloadState(): Promise<void> {
    await this.stateStore?.load();
  }

  private factoryRefusal(method: string): Error {
    return new Error(
      `ctx.${method}() is not allowed while the source factory runs; do side effects inside watch()`,
    );
  }

  private requireState(method: string): WakeSourceStateStore {
    if (this.phase === "factory") throw this.factoryRefusal(method);
    const store = this.stateStore;
    if (store === undefined) throw new Error(`ctx.state.${method}() is not bound to a source`);
    return store;
  }

  private getState(): unknown {
    return this.requireState("state.get").get();
  }

  private setState(value: unknown): void {
    this.requireState("state.set").set(value);
  }

  private log(message: string): void {
    if (this.phase === "factory") throw this.factoryRefusal("log");
    this.logSink(String(message));
  }

  private notify(message: string): void {
    if (this.phase === "factory") throw this.factoryRefusal("notify");
    this.notifySink(String(message));
  }

  private poll(intervalMs: number, tick: () => void | Promise<void>): void {
    if (this.phase === "factory") throw this.factoryRefusal("poll");
    if (this.phase === "closed" || !this.acceptingPolls) return;
    if (typeof intervalMs !== "number" || !Number.isFinite(intervalMs) || intervalMs <= 0) {
      throw new RangeError(
        `ctx.poll() intervalMs must be a positive number; received ${String(intervalMs)}`,
      );
    }
    if (typeof tick !== "function") throw new TypeError("ctx.poll() tick must be a function");
    const runner = new WakePollRunner({
      intervalMs,
      tick,
      timers: this.timers,
      onError: (error: unknown) => {
        this.logSink(`wake source poll failed: ${errorMessage(error)}`);
      },
    });
    this.polls.add(runner);
    runner.start();
  }
}
