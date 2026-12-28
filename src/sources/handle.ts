/**
 * A loaded wake source as the runtime sees it: metadata, a guarded `start` that
 * invokes the source's `watch(emit, signal)`, and an idempotent `stop` that drops late
 * emits, aborts the watch signal, clears poll timers, calls the source's own `stop()` and
 * flushes state.
 *
 * `start` never lets a source exception escape into the caller; emits with an
 * invalid key or a non-finite timestamp are dropped silently.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import type { WakeSourceContextController } from "./context.js";
import {
  isPromiseLike,
  normalizeWakeEvent,
  type WakeEmit,
  type WakeEventSink,
  type WakeSource,
  type WakeSourceLayer,
} from "./contract.js";

export interface LoadedWakeSourceOptions {
  readonly source: WakeSource;
  readonly layer: WakeSourceLayer;
  readonly file?: string;
  readonly hash?: string;
  readonly context: WakeSourceContextController;
  readonly now: () => number;
  readonly log: (message: string) => void;
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class LoadedWakeSource {
  readonly id: string;
  readonly describe?: string;
  readonly layer: WakeSourceLayer;
  readonly file?: string;
  readonly hash?: string;
  private readonly source: WakeSource;
  private readonly context: WakeSourceContextController;
  private readonly now: () => number;
  private readonly log: (message: string) => void;
  private started = false;
  private controller: AbortController | undefined;
  private stopped = false;
  private stopPromise: Promise<void> | undefined;

  constructor(options: LoadedWakeSourceOptions) {
    this.id = options.source.id;
    if (options.source.describe !== undefined) this.describe = options.source.describe;
    this.layer = options.layer;
    if (options.file !== undefined) this.file = options.file;
    if (options.hash !== undefined) this.hash = options.hash;
    this.source = options.source;
    this.context = options.context;
    this.now = options.now;
    this.log = options.log;
  }

  /** Bind an emit sink and call the source's `watch`; a second call is a no-op. */
  start(sink: WakeEventSink): void {
    if (this.stopped || this.started) return;
    this.started = true;
    const controller = new AbortController();
    this.controller = controller;
    const emit: WakeEmit = (input) => {
      if (this.stopped) return;
      const event = normalizeWakeEvent(input, this.now());
      if (event === undefined) return;
      try {
        sink(event);
      } catch (error) {
        this.report("emit handler failed", error);
      }
    };
    let result: unknown;
    try {
      result = this.source.watch(emit, controller.signal);
    } catch (error) {
      this.report("watch failed", error);
      return;
    }
    if (isPromiseLike(result)) {
      void Promise.resolve(result).catch((error: unknown) => {
        if (!this.stopped) this.report("watch failed", error);
      });
    }
  }

  /** Whether the source offers an on-demand detail lookup. */
  hasDetail(): boolean {
    return typeof this.source.fetchDetail === "function";
  }

  /** Ask the source for one key's full detail; the source need not be watching. */
  async fetchDetail(key: string): Promise<unknown> {
    const fetch = this.source.fetchDetail;
    if (typeof fetch !== "function") {
      throw new Error(`wake source ${this.id} does not define fetchDetail(key)`);
    }
    return await fetch.call(this.source, key);
  }

  /** Stop the source once: late emits drop, signal aborts, poll timers clear, state flushes. */
  stop(): Promise<void> {
    if (this.stopPromise !== undefined) return this.stopPromise;
    this.stopped = true;
    this.stopPromise = this.stopOnce();
    return this.stopPromise;
  }

  /** Wait for the newest source-state write to land. */
  flushState(): Promise<void> {
    return this.context.flushState();
  }

  /** Re-read persisted state after a previous handle flushed its cursor. */
  reloadState(): Promise<void> {
    return this.context.reloadState();
  }

  /** Dispose an unstarted duplicate handle without invoking the source's stop(). */
  async discard(): Promise<void> {
    this.stopped = true;
    this.context.dispose();
    await this.context.flushState().catch(() => undefined);
  }

  private async stopOnce(): Promise<void> {
    this.controller?.abort();
    this.context.disposeTimers();
    try {
      const result = this.source.stop();
      if (isPromiseLike(result)) await result;
    } catch (error) {
      this.report("stop failed", error);
    } finally {
      this.context.dispose();
      await this.context.flushState().catch(() => undefined);
    }
  }

  private report(what: string, error: unknown): void {
    this.log(`wake source ${this.id}: ${what}: ${describeError(error)}`);
  }
}
