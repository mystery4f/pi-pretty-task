/**
 * Each wake source's persisted cursor, isolated by `(sessionId, sourceId)` and,
 * for a params instance, by the canonical params hash (ADR-0059), written
 * atomically under the session's `.pi/tasks/<session>/sources/` state
 * directory. A cold start has no file and answers `undefined`, which is what a
 * source uses to record its baseline instead of replaying old events.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { writeAtomic } from "../tasks/base/atomic.js";
import { sessionTaskDirectory } from "../tasks/base/runtime-state.js";
import { wakeParamsHash } from "./params.js";

/** On-disk state schema version; older shapes decode by reading `value`. */
export const WAKE_SOURCE_STATE_VERSION = 1;

/** The directory under one session's task folder that holds source cursors. */
export const WAKE_STATE_DIRECTORY = "sources";

/** Where a source's state lives: the session's working directory and id. */
export interface WakeStateScope {
  readonly cwd: string;
  readonly sessionId: string;
}

/** File-name-safe source segment; dots are escaped so `..` cannot climb out. */
export function safeSourceSegment(value: string): string {
  const encoded = encodeURIComponent(value).replace(/\./g, "%2E").replace(/\*/g, "%2A");
  return encoded.length > 0 ? encoded : "source";
}

/** The state file of one source instance in one session (ADR-0059). */
export function sourceStatePath(
  scope: WakeStateScope,
  sourceId: string,
  canonicalParams?: string,
): string {
  const file =
    canonicalParams === undefined
      ? `${safeSourceSegment(sourceId)}.json`
      : `${safeSourceSegment(sourceId)}.${wakeParamsHash(canonicalParams)}.json`;
  return join(sessionTaskDirectory(scope.cwd, scope.sessionId), WAKE_STATE_DIRECTORY, file);
}

interface DecodedState {
  readonly ok: boolean;
  readonly value: unknown;
  readonly text?: string;
}

function decodeState(text: string): DecodedState {
  try {
    const parsed: unknown = JSON.parse(text.replace(/^\uFEFF/, ""));
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return { ok: false, value: undefined };
    }
    const doc = parsed as Record<string, unknown>;
    return { ok: true, value: doc.value, text };
  } catch {
    return { ok: false, value: undefined };
  }
}

function serializeState(value: unknown): string {
  const doc: Record<string, unknown> = { version: WAKE_SOURCE_STATE_VERSION };
  if (value !== undefined) doc.value = value;
  return `${JSON.stringify(doc, null, 2)}\n`;
}

/** The state surface a source context needs; the real and trial stores implement it. */
export interface WakeSourceStateStore {
  load(): Promise<void>;
  get(): unknown;
  set(value: unknown): void;
  flush(): Promise<void>;
}
/**
 * One source's cursor memory plus its atomic file. `get`/`set` are synchronous
 * for the source; `set` queues a coalesced atomic write, and `flush` waits for
 * the write to land. Corrupt reads fall back to `.prev` and then to `undefined`.
 */
export class SourceStateStore implements WakeSourceStateStore {
  private readonly path: string;
  private value: unknown = undefined;
  private lastGeneration: string | undefined;
  private pending: string | undefined;
  private writes: Promise<void> | undefined;

  constructor(path: string) {
    this.path = path;
  }

  /** The file this store writes. */
  get filePath(): string {
    return this.path;
  }

  /** The previous generation, read when the current file is corrupt. */
  get previousFilePath(): string {
    return `${this.path}.prev`;
  }

  async load(): Promise<void> {
    const current = await this.read(this.path);
    if (current.ok) {
      this.value = current.value;
      this.lastGeneration = current.text;
      return;
    }
    const previous = await this.read(this.previousFilePath);
    if (previous.ok) {
      this.value = previous.value;
      this.lastGeneration = previous.text;
      return;
    }
    this.value = undefined;
    this.lastGeneration = undefined;
  }

  get(): unknown {
    return this.value;
  }

  /**
   * Update the value and queue its write. A value JSON cannot represent throws
   * before the memory changes, so a bad call does not poison the cursor.
   */
  set(value: unknown): void {
    const payload = serializeState(value);
    this.value = value;
    this.pending = payload;
    if (this.writes === undefined) {
      this.writes = this.drain().finally(() => {
        this.writes = undefined;
      });
    }
  }

  /** Wait until the newest queued value is on disk. */
  flush(): Promise<void> {
    return this.writes ?? Promise.resolve();
  }

  private async drain(): Promise<void> {
    while (this.pending !== undefined) {
      const generation = this.pending;
      this.pending = undefined;
      await this.write(generation);
    }
  }

  private async write(generation: string): Promise<void> {
    try {
      await mkdir(dirname(this.path), { recursive: true });
      if (this.lastGeneration !== undefined && this.lastGeneration !== generation) {
        await writeAtomic(this.previousFilePath, this.lastGeneration);
      }
      await writeAtomic(this.path, generation);
      this.lastGeneration = generation;
    } catch {
      // State persistence is best effort: a full disk or a locked file must not
      // fail the source's tick. The in-memory cursor stays correct for this run.
    }
  }

  private async read(path: string): Promise<DecodedState> {
    let text: string;
    try {
      text = await readFile(path, "utf8");
    } catch {
      return { ok: false, value: undefined };
    }
    return decodeState(text);
  }
}
