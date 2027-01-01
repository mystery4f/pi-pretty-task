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
  sanitizeWakeKey,
  type WakeEmit,
  type WakeEventSink,
  type WakeSource,
  type WakeSourceAutostartContext,
  type WakeSourceLayer,
} from "./contract.js";
import {
  canonicalWakeParams,
  freezeWakeParams,
  normalizeWakeParams,
  type WakeParams,
} from "./params.js";

export interface LoadedWakeSourceOptions {
  readonly source: WakeSource;
  readonly layer: WakeSourceLayer;
  readonly file?: string;
  readonly hash?: string;
  readonly context: WakeSourceContextController;
  readonly now: () => number;
  readonly log: (message: string) => void;
  /** Canonical params for a params instance (ADR-0059); absent for the no-params instance. */
  readonly params?: Record<string, unknown>;
  readonly canonicalParams?: string;
  /** Creates a fresh instance from the same source factory; built-ins have none. */
  readonly spawnInstance?: (options: WakeSourceInstanceOptions) => Promise<LoadedWakeSource>;
}

/** Input for creating one params instance from a loaded source handle. */
export interface WakeSourceInstanceOptions {
  readonly params: Record<string, unknown>;
  readonly canonicalParams: string;
}
function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** A valid or invalid emit that could not reach the runtime queue (ADR-0063). */
export interface WakeEmitDiscard {
  readonly outcome: "invalid" | "dropped";
  readonly key: string;
  readonly at: number;
}

export type WakeEmitDiscardSink = (discard: WakeEmitDiscard) => void;

function discardFromInput(input: unknown, now: number): { key: string; at: number } {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return { key: "", at: now };
  }
  const record = input as Record<string, unknown>;
  const key = sanitizeWakeKey(record.key) ?? "";
  const at = typeof record.at === "number" && Number.isFinite(record.at) ? record.at : now;
  return { key, at };
}
export class LoadedWakeSource {
  readonly id: string;
  readonly describe?: string;
  /** Source-declared exclusivity hint (ADR-0062); false when absent or false. */
  readonly exclusive: boolean;
  readonly layer: WakeSourceLayer;
  readonly file?: string;
  readonly hash?: string;
  /** Frozen canonical params for a params instance; absent for the no-params instance. */
  readonly params?: WakeParams;
  /** Canonical JSON of `params`, the identity reload and presence derive. */
  readonly canonicalParams?: string;
  private readonly source: WakeSource;
  private readonly context: WakeSourceContextController;
  private readonly now: () => number;
  private readonly log: (message: string) => void;
  private readonly spawner?: (options: WakeSourceInstanceOptions) => Promise<LoadedWakeSource>;
  private started = false;
  private controller: AbortController | undefined;
  private stopped = false;
  private stopPromise: Promise<void> | undefined;

  constructor(options: LoadedWakeSourceOptions) {
    this.id = options.source.id;
    if (options.source.describe !== undefined) this.describe = options.source.describe;
    this.exclusive = options.source.exclusive === true;
    this.layer = options.layer;
    if (options.file !== undefined) this.file = options.file;
    if (options.hash !== undefined) this.hash = options.hash;
    this.source = options.source;
    this.context = options.context;
    this.now = options.now;
    this.log = options.log;
    this.spawner = options.spawnInstance;
    if (options.params !== undefined) {
      this.params = freezeWakeParams(options.params);
      this.canonicalParams = options.canonicalParams ?? canonicalWakeParams(options.params);
    } else if (options.canonicalParams !== undefined) {
      this.canonicalParams = options.canonicalParams;
    }
  }

  /** Bind an emit sink and call the source's `watch`; a second call is a no-op. */
  start(sink: WakeEventSink, onDiscard?: WakeEmitDiscardSink): void {
    if (this.stopped || this.started) return;
    this.started = true;
    const controller = new AbortController();
    this.controller = controller;
    const notifyDiscard = (discard: WakeEmitDiscard): void => {
      if (onDiscard === undefined) return;
      try {
        onDiscard(discard);
      } catch (error) {
        this.report("discard handler failed", error);
      }
    };
    const emit: WakeEmit = (input) => {
      const now = this.now();
      const event = normalizeWakeEvent(input, now);
      if (event === undefined) {
        const info = discardFromInput(input, now);
        notifyDiscard({ outcome: "invalid", ...info });
        return;
      }
      if (this.stopped) {
        notifyDiscard({ outcome: "dropped", key: event.key, at: event.at });
        return;
      }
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

  /** Whether the source defines a source-defined autostart condition (ADR-0071). */
  hasAutostartWhen(): boolean {
    return typeof this.source.autostartWhen === "function";
  }

  /** Invoke autostartWhen on this base source object (ADR-0071). */
  callAutostartWhen(context: WakeSourceAutostartContext): unknown {
    const condition = this.source.autostartWhen;
    if (typeof condition !== "function") return undefined;
    return condition.call(this.source, context);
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
  /**
   * Build a separate instance from the same source factory with these params
   * (ADR-0059). For a source loaded from a file the factory runs again with a
   * fresh ctx; a built-in has no factory and refuses params.
   */
  async spawnInstance(params: Readonly<Record<string, unknown>>): Promise<LoadedWakeSource> {
    if (this.spawner === undefined) {
      throw new Error(
        `wake source "${this.id}" cannot create a params instance: ${
          this.layer === "builtin" ? "a built-in source" : "the source has no factory"
        } does not support params`,
      );
    }
    const normalized = normalizeWakeParams(params);
    if (!normalized.ok) throw new Error(`Invalid params: ${normalized.reason}`);
    const canonicalParams = canonicalWakeParams(normalized.params);
    return await this.spawner({ params: normalized.params, canonicalParams });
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
