/**
 * The event-loop wake text and suspend batch rules (ADR-0056).
 *
 * External content never enters the wake: a fire carries the loop's own prompt
 * plus one data line naming the source and the accepted event keys. The helpers
 * here are pure so the delivery path and the tests agree on one wording.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import type { WakeEvent } from "../../sources/contract.js";
import { WakeDedupeRing } from "../../sources/dedupe.js";

/** How many pending keys one suspended wake keeps; the rest are counted only. */
export const WAKE_PENDING_KEY_LIMIT = 5;

/** Keys shown on the merged data line before the count takes over. */
const WAKE_KEYS_SHOWN = 3;

/** What one wake carries about the events that caused it. */
export interface EventWakeSummary {
  readonly source: string;
  readonly keys: readonly string[];
  readonly total: number;
}

/**
 * The one data line appended to the prompt. A single event keeps the singular
 * form; several events list up to three keys and count the rest, so an event
 * storm cannot grow the prompt without bound (ADR-0056).
 */
export function formatWakeEventLine(
  source: string,
  keys: readonly string[],
  total: number,
): string {
  if (total <= 1 && keys.length >= 1) return `wake event: ${source} · key ${keys[0]}`;
  const shown = keys.slice(0, WAKE_KEYS_SHOWN);
  const extra = Math.max(0, total - shown.length);
  const suffix = extra > 0 ? ` (+${String(extra)} more)` : "";
  return `wake event: ${source} · keys ${shown.join(", ")}${suffix}`;
}

/** Prompt plus the event data line, separated by exactly one newline. */
export function appendWakeEventLine(prompt: string, line: string): string {
  const body = prompt.replace(/\n+$/u, "");
  return `${body}\n${line}`;
}

/** The accepted keys of one synchronous batch, in arrival order, deduped in batch. */
export function acceptWakeEvents(
  window: readonly string[] | undefined,
  events: readonly WakeEvent[],
): { readonly keys: string[]; readonly window: string[] } {
  const ring = WakeDedupeRing.fromJSON(window);
  const keys: string[] = [];
  for (const event of events) {
    if (ring.accept(event.key)) keys.push(event.key);
  }
  return { keys, window: ring.serialize() };
}

/** Keep only the newest pending keys, leaving the oldest out of the prompt. */
export function retainPendingKeys(keys: readonly string[]): string[] {
  if (keys.length <= WAKE_PENDING_KEY_LIMIT) return [...keys];
  return keys.slice(keys.length - WAKE_PENDING_KEY_LIMIT);
}

/** Merge one arriving batch into a loop's suspended wake state. */
export function appendPendingWake(
  existing: { readonly keys?: readonly string[]; readonly count?: number },
  arriving: readonly string[],
): { readonly keys: string[]; readonly count: number } {
  const count = (existing.count ?? 0) + arriving.length;
  return {
    keys: retainPendingKeys([...(existing.keys ?? []), ...arriving]),
    count,
  };
}
