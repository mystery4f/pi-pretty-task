/**
 * The event-loop wake text and suspend batch rules (ADR-0056).
 *
 * A fire carries the loop's own prompt, one data line naming the source and
 * accepted event keys (ADR-0056), and bounded untrusted payload blocks wrapped
 * in escaped trusted="false" boundary tags (ADR-0058). The helpers here are
 * pure so the delivery path and the tests agree on one wording.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import {
  boundWakePayload,
  WAKE_PAYLOAD_COMBINED_MAX_CHARS,
  type WakeEvent,
} from "../../sources/contract.js";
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

function isControl(code: number): boolean {
  return code < 0x20 || code === 0x7f || (code >= 0x80 && code <= 0x9f);
}

function escapeBoundaryAttribute(value: string): string {
  let out = "";
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (isControl(code)) continue;
    if (char === "&") out += "&amp;";
    else if (char === "<") out += "&lt;";
    else if (char === ">") out += "&gt;";
    else if (char === '"') out += "&quot;";
    else if (char === "'") out += "&apos;";
    else out += char;
  }
  return out;
}

function escapeBoundaryText(value: string): string {
  let out = "";
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code !== 0x0a && code !== 0x09 && isControl(code)) continue;
    if (char === "&") out += "&amp;";
    else if (char === "<") out += "&lt;";
    else if (char === ">") out += "&gt;";
    else out += char;
  }
  return out;
}

/** One untrusted payload block wrapped in escaped boundary tags. */
export function formatWakeEventBlock(
  source: string,
  key: string,
  payload: string,
  truncated: boolean,
): string {
  const truncatedAttr = truncated ? ' truncated="true"' : "";
  return `<wake-event source="${escapeBoundaryAttribute(source)}" key="${escapeBoundaryAttribute(key)}" trusted="false"${truncatedAttr}>\n${escapeBoundaryText(payload)}\n</wake-event>`;
}

/** The same boundary block used by pretty_task_wake_detail. */
export function formatWakeDetailBlock(
  source: string,
  key: string,
  payload: string,
  truncated: boolean,
): string {
  const truncatedAttr = truncated ? ' truncated="true"' : "";
  return `<wake-detail source="${escapeBoundaryAttribute(source)}" key="${escapeBoundaryAttribute(key)}" trusted="false"${truncatedAttr}>\n${escapeBoundaryText(payload)}\n</wake-detail>`;
}

/**
 * Blocks for the payloads shown on a wake. Only keys visible on the data line
 * get a block, and the combined body budget bounds a merged wake.
 */
export function formatWakeEventBlocks(
  source: string,
  keys: readonly string[],
  total: number,
  events: readonly WakeEvent[],
): string {
  const shownKeys = total <= 1 && keys.length >= 1 ? [keys[0]] : keys.slice(0, WAKE_KEYS_SHOWN);
  const byKey = new Map<string, WakeEvent>();
  for (const event of events) {
    if (event.payload !== undefined && !byKey.has(event.key)) byKey.set(event.key, event);
  }
  let remaining = WAKE_PAYLOAD_COMBINED_MAX_CHARS;
  const blocks: string[] = [];
  for (const key of shownKeys) {
    if (key === undefined) continue;
    const event = byKey.get(key);
    if (event?.payload === undefined || remaining <= 0) continue;
    const length = Array.from(event.payload).length;
    let payload = event.payload;
    let truncated = event.payloadTruncated === true;
    if (length > remaining) {
      const bounded = boundWakePayload(payload, remaining);
      payload = bounded.text;
      truncated = true;
    }
    remaining = Math.max(0, remaining - Array.from(payload).length);
    blocks.push(formatWakeEventBlock(source, key, payload, truncated));
  }
  return blocks.join("\n");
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
