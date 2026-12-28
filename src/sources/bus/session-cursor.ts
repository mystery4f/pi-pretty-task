/**
 * Per-session persisted cursor for the wake-source bus (ADR-0064).
 *
 * Cursors live beside a session's task records, keyed by the daemon's bus
 * instance key. A missing or corrupt file reads as no cursors so a fresh
 * subscribe takes the source's current baseline.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { writeAtomic } from "../../tasks/base/atomic.js";
import { sessionTaskDirectory } from "../../tasks/base/runtime-state.js";
import type { WakeBusCursor } from "./protocol.js";

export const BUS_CURSOR_FILE = "bus-cursors.json";

export function sessionBusCursorFile(cwd: string, sessionId: string): string {
  return join(sessionTaskDirectory(cwd, sessionId), "sources", BUS_CURSOR_FILE);
}

export async function readSessionBusCursors(
  cwd: string,
  sessionId: string,
): Promise<Map<string, WakeBusCursor>> {
  const file = sessionBusCursorFile(cwd, sessionId);
  try {
    const raw = JSON.parse(await readFile(file, "utf8")) as unknown;
    if (
      typeof raw !== "object" ||
      raw === null ||
      (raw as { version?: unknown }).version !== 1 ||
      typeof (raw as { cursors?: unknown }).cursors !== "object" ||
      (raw as { cursors?: unknown }).cursors === null
    ) {
      return new Map();
    }
    const cursors = new Map<string, WakeBusCursor>();
    for (const [key, value] of Object.entries(
      (raw as { cursors: Record<string, unknown> }).cursors,
    )) {
      if (
        typeof value === "object" &&
        value !== null &&
        typeof (value as { epoch?: unknown }).epoch === "string" &&
        typeof (value as { seq?: unknown }).seq === "number" &&
        Number.isSafeInteger((value as { seq: number }).seq) &&
        (value as { seq: number }).seq >= 0
      ) {
        cursors.set(key, {
          epoch: (value as { epoch: string }).epoch,
          seq: (value as { seq: number }).seq,
        });
      }
    }
    return cursors;
  } catch {
    return new Map();
  }
}

export async function writeSessionBusCursors(
  cwd: string,
  sessionId: string,
  cursors: ReadonlyMap<string, WakeBusCursor>,
): Promise<void> {
  const file = sessionBusCursorFile(cwd, sessionId);
  await mkdir(dirname(file), { recursive: true });
  const entries = [...cursors.entries()].sort(([left], [right]) => left.localeCompare(right));
  const body = JSON.stringify({ version: 1, cursors: Object.fromEntries(entries) }, null, 2);
  await writeAtomic(file, `${body}\n`);
}
