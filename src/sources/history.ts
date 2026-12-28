/**
 * Per-source wake event history sidecar (ADR-0063).
 *
 * One JSON file per source under `<agentDir>/pretty-task/history/`, holding the
 * newest 500 events with their per-loop outcomes and never any payload text.
 * History is inspection-only: writes are queued and coalesced per source,
 * failures are swallowed, and corrupt files read as empty history.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { writeAtomic } from "../tasks/base/atomic.js";
import { safeSourceSegment } from "./state.js";

/** Schema version of one sidecar history file. */
export const WAKE_HISTORY_VERSION = 1;

/** Newest entries kept per source; older entries roll off the front. */
export const WAKE_HISTORY_LIMIT = 500;

/** Newest entries one detail view or loop_list response renders. */
export const WAKE_HISTORY_DETAIL_ROWS = 10;

/** Directory under the agent directory that holds source history files. */
export const WAKE_HISTORY_DIRECTORY = "history";

export type WakeHistoryOutcome = "woke" | "merged" | "deduped" | "pending" | "dropped" | "invalid";

export interface WakeLoopOutcome {
  readonly loopId: string;
  readonly outcome: WakeHistoryOutcome;
}

export interface WakeHistoryEntry {
  readonly at: number;
  readonly source: string;
  readonly key: string;
  readonly outcomes: readonly WakeLoopOutcome[];
}

export interface WakeHistoryFile {
  readonly version: 1;
  readonly source: string;
  readonly entries: readonly WakeHistoryEntry[];
}

export interface WakeHistoryStoreOptions {
  readonly log?: (message: string) => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function decodeOutcome(value: unknown): WakeHistoryOutcome | undefined {
  switch (value) {
    case "woke":
    case "merged":
    case "deduped":
    case "pending":
    case "dropped":
    case "invalid":
      return value;
    default:
      return undefined;
  }
}

function decodeLoopOutcome(value: unknown): WakeLoopOutcome | undefined {
  if (!isRecord(value) || typeof value.loopId !== "string") return undefined;
  const outcome = decodeOutcome(value.outcome);
  if (outcome === undefined) return undefined;
  return { loopId: value.loopId, outcome };
}

function decodeEntry(value: unknown, sourceId: string): WakeHistoryEntry | undefined {
  if (!isRecord(value)) return undefined;
  if (!isFiniteNumber(value.at) || value.source !== sourceId || typeof value.key !== "string") {
    return undefined;
  }
  if (!Array.isArray(value.outcomes)) return undefined;
  const outcomes: WakeLoopOutcome[] = [];
  for (const item of value.outcomes) {
    const decoded = decodeLoopOutcome(item);
    if (decoded === undefined) return undefined;
    outcomes.push(decoded);
  }
  return { at: value.at, source: value.source, key: value.key, outcomes };
}

function decodeHistory(value: unknown, sourceId: string): readonly WakeHistoryEntry[] {
  if (!isRecord(value) || value.version !== WAKE_HISTORY_VERSION) return [];
  if (value.source !== sourceId || !Array.isArray(value.entries)) return [];
  const entries: WakeHistoryEntry[] = [];
  for (const item of value.entries) {
    const entry = decodeEntry(item, sourceId);
    if (entry === undefined) return [];
    entries.push(entry);
  }
  return entries;
}

/** Directory holding every source's wake event history file. */
export function wakeHistoryDirectory(agentDir: string): string {
  return join(agentDir, "pretty-task", WAKE_HISTORY_DIRECTORY);
}

/** Sidecar file for one source id; shared by every session. */
export function wakeHistoryPath(agentDir: string, sourceId: string): string {
  return join(wakeHistoryDirectory(agentDir), `${safeSourceSegment(sourceId)}.json`);
}

async function readHistoryFile(
  agentDir: string,
  sourceId: string,
): Promise<readonly WakeHistoryEntry[]> {
  try {
    const text = await readFile(wakeHistoryPath(agentDir, sourceId), "utf8");
    return decodeHistory(JSON.parse(text.replace(/^\uFEFF/, "")) as unknown, sourceId);
  } catch {
    return [];
  }
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

type HistoryOperation = (entries: WakeHistoryEntry[]) => void;

/**
 * Serializes read-modify-write per source and coalesces operations queued in
 * the same tick into one atomic write. Reads wait for the source queue first.
 */
export class WakeHistoryStore {
  private readonly agentDir: string;
  private readonly log?: (message: string) => void;
  private readonly operations = new Map<string, HistoryOperation[]>();
  private readonly draining = new Map<string, Promise<void>>();

  constructor(agentDir: string, options: WakeHistoryStoreOptions = {}) {
    this.agentDir = agentDir;
    if (options.log !== undefined) this.log = options.log;
  }

  /** Queue entries in emit order for one source; never awaits disk. */
  append(sourceId: string, entries: readonly WakeHistoryEntry[]): void {
    if (entries.length === 0) return;
    this.enqueue(sourceId, (current) => {
      current.push(...entries);
    });
  }

  /**
   * Rewrite the newest pending entry for each delivered key of one loop into
   * the final wake outcome. Keys whose entry rolled off stay untouched.
   */
  markPending(
    sourceId: string,
    loopId: string,
    keys: readonly string[],
    outcome: "woke" | "merged",
  ): void {
    if (keys.length === 0) return;
    const wanted = new Set(keys);
    this.enqueue(sourceId, (current) => {
      const updated = new Set<string>();
      for (let index = current.length - 1; index >= 0; index--) {
        const entry = current[index];
        if (entry === undefined || !wanted.has(entry.key) || updated.has(entry.key)) continue;
        let changed = false;
        const outcomes = entry.outcomes.map((item) => {
          if (item.loopId === loopId && item.outcome === "pending") {
            changed = true;
            return { ...item, outcome };
          }
          return item;
        });
        if (!changed) continue;
        current[index] = { ...entry, outcomes };
        updated.add(entry.key);
      }
    });
  }

  /**
   * Bus-mode outcome report (ADR-0064): merge one loop's outcome into the
   * newest entry with the same key and timestamp, or append a new entry when
   * the event's first report arrives. Entries rolled off stay rolled off; a
   * later transition for them is not backfilled.
   */
  recordOutcome(
    sourceId: string,
    report: {
      readonly at: number;
      readonly key: string;
      readonly loopId: string;
      readonly outcome: WakeHistoryOutcome;
    },
  ): void {
    this.enqueue(sourceId, (current) => {
      for (let index = current.length - 1; index >= 0; index--) {
        const entry = current[index];
        if (entry === undefined || entry.key !== report.key || entry.at !== report.at) continue;
        const existing = entry.outcomes.find((item) => item.loopId === report.loopId);
        if (existing === undefined) {
          current[index] = {
            ...entry,
            outcomes: [...entry.outcomes, { loopId: report.loopId, outcome: report.outcome }],
          };
          return;
        }
        if (existing.outcome === report.outcome) return;
        if (
          existing.outcome === "pending" &&
          (report.outcome === "woke" || report.outcome === "merged")
        ) {
          current[index] = {
            ...entry,
            outcomes: entry.outcomes.map((item) =>
              item.loopId === report.loopId ? { ...item, outcome: report.outcome } : item,
            ),
          };
        }
        return;
      }
      current.push({
        at: report.at,
        source: sourceId,
        key: report.key,
        outcomes: [{ loopId: report.loopId, outcome: report.outcome }],
      });
    });
  }

  /** Drain this source's queue, then read its history; errors read as empty. */
  async read(sourceId: string): Promise<readonly WakeHistoryEntry[]> {
    for (;;) {
      const task = this.draining.get(sourceId);
      if (task === undefined) break;
      await task;
    }
    return await readHistoryFile(this.agentDir, sourceId);
  }

  private enqueue(sourceId: string, operation: HistoryOperation): void {
    let pending = this.operations.get(sourceId);
    if (pending === undefined) {
      pending = [];
      this.operations.set(sourceId, pending);
    }
    pending.push(operation);
    if (this.draining.has(sourceId)) return;
    const task = this.drain(sourceId);
    this.draining.set(sourceId, task);
    void task.catch(() => undefined);
  }

  private async drain(sourceId: string): Promise<void> {
    try {
      for (;;) {
        await Promise.resolve();
        const operations = this.operations.get(sourceId);
        if (operations === undefined || operations.length === 0) break;
        this.operations.delete(sourceId);
        try {
          const current = [...(await readHistoryFile(this.agentDir, sourceId))];
          for (const operation of operations) operation(current);
          const file: WakeHistoryFile = {
            version: WAKE_HISTORY_VERSION,
            source: sourceId,
            entries: current.slice(-WAKE_HISTORY_LIMIT),
          };
          const path = wakeHistoryPath(this.agentDir, sourceId);
          await mkdir(dirname(path), { recursive: true });
          await writeAtomic(path, `${JSON.stringify(file)}\n`);
        } catch (error) {
          this.log?.(`wake history write failed for ${sourceId}: ${describeError(error)}`);
        }
      }
    } finally {
      this.draining.delete(sourceId);
    }
  }
}
