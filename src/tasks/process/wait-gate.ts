/**
 * Who is holding a turn right now, and how a key press lets one go.
 *
 * Two kinds of call wait here: a blocking run (`pretty_task_bg_run wait: true`)
 * and a `pretty_task_bg_wait`. They differ in what they answer with, not in the
 * rule a release follows — none waiting answers nothing, more than one answers
 * ambiguous and acts on none, one is let go and says how long it held the turn
 * (ADR-0020, ADR-0025). That rule lives here once so the two cannot drift.
 *
 * The gate keeps no lifecycle of its own: a wait ends through the release the
 * caller registered, and the caller's own `finally` drops the entry.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

/** One entry a key press can let go: since when, and how to end it. */
export interface Waiter {
  /** When the wait began, so a release can say how long the call held the turn. */
  readonly startedAt: number;
  /** Ends the wait without touching the work; false when it was already over. */
  readonly release: () => boolean;
}

/** What one release answered. */
export type GateRelease<T> =
  | { readonly kind: "released"; readonly waiter: T; readonly afterSeconds: number }
  | { readonly kind: "nothing" }
  | { readonly kind: "ambiguous"; readonly waiting: number };

export class WaitGate<T extends Waiter> {
  readonly #waiters = new Map<string, T>();
  readonly #now: () => number;

  constructor(now: () => number) {
    this.#now = now;
  }

  /**
   * Register one running wait and answer the handle that drops it again. The
   * handle is idempotent and matches by identity, so a later wait under the same
   * key is never dropped by an earlier one's cleanup.
   */
  add(key: string, waiter: T): () => void {
    this.#waiters.set(key, waiter);
    return () => {
      const current = this.#waiters.get(key);
      if (current === waiter) this.#waiters.delete(key);
    };
  }

  count(): number {
    return this.#waiters.size;
  }

  /** Whole seconds a wait has lasted, rounded the way a detach's `afterSeconds` is. */
  secondsSince(startedAt: number): number {
    return Math.max(0, Math.round((this.#now() - startedAt) / 1000));
  }

  /**
   * Let exactly one wait go. None answers `nothing`; more than one answers
   * `ambiguous` and acts on none, because picking one out of several is the
   * mistake ADR-0020 refuses. A release that finds the wait already over answers
   * `nothing` too: there is nothing left to let go.
   */
  releaseOne(): GateRelease<T> {
    if (this.#waiters.size === 0) return { kind: "nothing" };
    if (this.#waiters.size > 1) return { kind: "ambiguous", waiting: this.#waiters.size };
    const entries = [...this.#waiters.entries()];
    const only = entries[0];
    if (only === undefined) return { kind: "nothing" };
    const [key, waiter] = only;
    if (!waiter.release()) return { kind: "nothing" };
    // The caller's `finally` runs on the next microtask, and the key that let
    // this one go may come again before it does; dropping the entry here keeps
    // the count honest for that press instead of answering `ambiguous` about a
    // spent handle.
    this.#waiters.delete(key);
    return { kind: "released", waiter, afterSeconds: this.secondsSince(waiter.startedAt) };
  }
}
