/**
 * Per-session wake-source presence (ADR-0056, ADR-0059).
 *
 * There is no machine lease and no heartbeat: every session writes one record
 * per source instance it listens to on listen, removes it on unlisten and
 * session exit, and a reader prunes records whose process id is gone. Pure
 * filesystem state, so the runtime and the panel can share one shape. A params
 * instance's record carries its canonical params and a hash suffix in its file
 * name; a record without params is the no-params instance, so older files keep
 * their old shape.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { mkdir, readdir, readFile, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { writeAtomic } from "../tasks/base/atomic.js";
import { canonicalWakeParams, normalizeWakeParams, wakeParamsHash } from "./params.js";

/** One session's claim to listen to one wake-source instance. */
export interface WakePresenceRecord {
  readonly sessionId: string;
  readonly pid: number;
  readonly sourceId: string;
  /** Canonical params for a params instance (ADR-0059); absent for the no-params instance. */
  readonly params?: Record<string, unknown>;
}

const PRESENCE_SEGMENT = join("pretty-task", "presence");

/** Directory holding every session's wake-source presence records. */
export function wakePresenceDirectory(agentDir: string): string {
  return join(agentDir, PRESENCE_SEGMENT);
}

/**
 * Deterministic file for one instance. No params keeps the old
 * `(sourceId, sessionId)` name; params append the canonical params hash.
 */
export function wakePresencePath(
  agentDir: string,
  sourceId: string,
  sessionId: string,
  canonicalParams?: string,
): string {
  const source = encodeURIComponent(sourceId);
  const session = encodeURIComponent(sessionId);
  const suffix = canonicalParams === undefined ? "" : `__${wakeParamsHash(canonicalParams)}`;
  return join(wakePresenceDirectory(agentDir), `${source}__${session}${suffix}.json`);
}

/** Write or replace one session's presence record for one source instance. */
export async function writeWakePresence(
  agentDir: string,
  record: WakePresenceRecord,
  canonicalParams?: string,
): Promise<void> {
  let params: Record<string, unknown> | undefined;
  if (record.params !== undefined) {
    const normalized = normalizeWakeParams(record.params);
    if (!normalized.ok) throw new TypeError(`Invalid presence params: ${normalized.reason}`);
    params = normalized.params;
  }
  const canonical =
    canonicalParams ?? (params === undefined ? undefined : canonicalWakeParams(params));
  const written: WakePresenceRecord = params === undefined ? record : { ...record, params };
  const path = wakePresencePath(agentDir, record.sourceId, record.sessionId, canonical);
  await mkdir(dirname(path), { recursive: true });
  await writeAtomic(path, `${JSON.stringify(written)}\n`);
}

/** Remove one session's presence record for one source instance. */
export async function removeWakePresence(
  agentDir: string,
  sourceId: string,
  sessionId: string,
  canonicalParams?: string,
): Promise<void> {
  try {
    await unlink(wakePresencePath(agentDir, sourceId, sessionId, canonicalParams));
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
    let params: Record<string, unknown> | undefined;
    if (record.params !== undefined) {
      const normalized = normalizeWakeParams(record.params);
      if (!normalized.ok) return undefined;
      params = normalized.params;
    }
    return {
      sessionId: record.sessionId,
      pid: record.pid,
      sourceId: record.sourceId,
      ...(params === undefined ? {} : { params }),
    };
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

/** Live listeners for one source id, every instance included, pruning dead records. */
export async function wakePresenceForSource(
  agentDir: string,
  sourceId: string,
): Promise<WakePresenceRecord[]> {
  const all = await readWakePresence(agentDir, { prune: true });
  return all.filter((record) => record.sourceId === sourceId);
}

/**
 * Shared exclusive-source conflict notice (ADR-0062). Pure helper: listeners are
 * already-pruned records; the current session and duplicate session ids drop out.
 * Returns undefined for a shared source, when no other session listens, or when the
 * shared wording would be empty.
 */
export function wakeExclusiveNotice(
  source: { readonly id: string; readonly exclusive?: boolean },
  listeners: readonly WakePresenceRecord[],
  sessionId: string,
): string | undefined {
  if (source.exclusive !== true) return undefined;
  const sourceId = source.id;
  const others = [
    ...new Set(
      listeners
        .filter((record) => record.sourceId === sourceId && record.sessionId !== sessionId)
        .map((record) => `@${record.sessionId.slice(0, 6)}`),
    ),
  ].sort();
  if (others.length === 0) return undefined;
  const who = others.join(", ");
  const phrase =
    others.length === 1
      ? `another session is already listening (${who})`
      : `other sessions are already listening (${who})`;
  return `exclusive wake source "${sourceId}": ${phrase}; listening is still allowed (not blocked)`;
}
