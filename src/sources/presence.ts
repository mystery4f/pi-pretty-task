/**
 * Per-session wake-source presence (ADR-0056).
 *
 * There is no machine lease and no heartbeat: every session writes one record
 * per source it listens to on listen, removes it on unlisten and session exit,
 * and a reader prunes records whose process id is gone. Pure filesystem state,
 * so the runtime and the panel can share one shape.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { readdir, readFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import { writeAtomic } from "../tasks/base/atomic.js";

/** One session's claim to listen to one source. */
export interface WakePresenceRecord {
  readonly sessionId: string;
  readonly pid: number;
  readonly sourceId: string;
}

const PRESENCE_SEGMENT = join("pretty-task", "presence");

/** Directory holding every session's wake-source presence records. */
export function wakePresenceDirectory(agentDir: string): string {
  return join(agentDir, PRESENCE_SEGMENT);
}

/** Deterministic file for one `(sourceId, sessionId)` pair. */
export function wakePresencePath(agentDir: string, sourceId: string, sessionId: string): string {
  const source = encodeURIComponent(sourceId);
  const session = encodeURIComponent(sessionId);
  return join(wakePresenceDirectory(agentDir), `${source}__${session}.json`);
}

/** Write or replace one session's presence record. */
export async function writeWakePresence(
  agentDir: string,
  record: WakePresenceRecord,
): Promise<void> {
  await writeAtomic(
    wakePresencePath(agentDir, record.sourceId, record.sessionId),
    `${JSON.stringify(record)}\n`,
  );
}

/** Remove one session's presence record; a missing file is already the wanted state. */
export async function removeWakePresence(
  agentDir: string,
  sourceId: string,
  sessionId: string,
): Promise<void> {
  try {
    await unlink(wakePresencePath(agentDir, sourceId, sessionId));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

/** Whether a process id still answers: ESRCH is gone, EPERM is alive but not ours. */
function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function parseRecord(text: string): WakePresenceRecord | undefined {
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value !== "object" || value === null) return undefined;
    const record = value as Record<string, unknown>;
    if (typeof record.sessionId !== "string" || record.sessionId.length === 0) return undefined;
    if (typeof record.sourceId !== "string" || record.sourceId.length === 0) return undefined;
    if (typeof record.pid !== "number" || !Number.isInteger(record.pid) || record.pid <= 0)
      return undefined;
    return { sessionId: record.sessionId, pid: record.pid, sourceId: record.sourceId };
  } catch {
    return undefined;
  }
}

/**
 * Read every presence record, optionally pruning dead or corrupt files. A file
 * whose process is gone is removed; a live record is returned as written.
 */
export async function readWakePresence(
  agentDir: string,
  options: { readonly prune?: boolean } = {},
): Promise<WakePresenceRecord[]> {
  const directory = wakePresenceDirectory(agentDir);
  let names: string[];
  try {
    names = await readdir(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const live: WakePresenceRecord[] = [];
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    const file = join(directory, name);
    let text: string;
    try {
      text = await readFile(file, "utf8");
    } catch {
      continue;
    }
    const record = parseRecord(text);
    if (record === undefined || !pidAlive(record.pid)) {
      if (options.prune === true) await unlink(file).catch(() => undefined);
      continue;
    }
    live.push(record);
  }
  return live;
}

/** Live listeners for one source, pruning dead records while looking. */
export async function wakePresenceForSource(
  agentDir: string,
  sourceId: string,
): Promise<WakePresenceRecord[]> {
  const all = await readWakePresence(agentDir, { prune: true });
  return all.filter((record) => record.sourceId === sourceId);
}
