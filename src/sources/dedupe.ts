/**
 * Per-loop dedupe window for wake events (ADR-0056): the last 200 keys a loop
 * saw, oldest first. A ring hit is dropped silently; the window lives inside the
 * loop record so a restart keeps it. Pure logic: the store owns persistence.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

/** Most keys one loop remembers. */
export const WAKE_DEDUPE_LIMIT = 200;

export class WakeDedupeRing {
  private readonly keys: string[];
  private readonly limit: number;

  constructor(initial: readonly string[] = [], limit: number = WAKE_DEDUPE_LIMIT) {
    this.limit = limit;
    this.keys = initial.filter((key) => typeof key === "string").slice(-limit);
  }

  /** Rebuild a ring from a persisted value, tolerating corruption as an empty ring. */
  static fromJSON(value: unknown, limit: number = WAKE_DEDUPE_LIMIT): WakeDedupeRing {
    if (!Array.isArray(value)) return new WakeDedupeRing([], limit);
    const keys: string[] = [];
    for (const entry of value) {
      if (typeof entry === "string" && entry.length > 0 && !keys.includes(entry)) keys.push(entry);
    }
    return new WakeDedupeRing(keys, limit);
  }

  get size(): number {
    return this.keys.length;
  }

  /** Copies the window, oldest first. */
  keysSnapshot(): string[] {
    return [...this.keys];
  }

  has(key: string): boolean {
    return this.keys.includes(key);
  }

  /**
   * Accept a key unless it is already in the window. A new key enters at the
   * newest end and pushes the oldest out once the window is full.
   */
  accept(key: string): boolean {
    if (this.has(key)) return false;
    this.keys.push(key);
    while (this.keys.length > this.limit) this.keys.shift();
    return true;
  }

  /** What goes into the loop record; round-trips through {@link fromJSON}. */
  serialize(): string[] {
    return [...this.keys];
  }

  clear(): void {
    this.keys.length = 0;
  }
}
