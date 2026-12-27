/**
 * The task record file: one session's Task records — both kinds in one
 * document — written atomically and read with a previous-generation fallback.
 *
 * The file is the only place the panel's history comes from after a restart, so
 * it is written for machines and read defensively: anything that does not parse
 * as a record set is corruption, not an exception to throw at the user.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { mkdir, readFile } from "node:fs/promises";
import { kindFor, TASK_KINDS } from "../kinds.js";
import { writeAtomic } from "./atomic.js";
import { previousTaskRecordPath, taskRecordPath } from "./runtime-state.js";
import type { Task } from "./task.js";
import { isCount, isFiniteNumber, isObject, isStatus } from "./validate.js";

/**
 * On-disk schema version. One version covers every kind; a change that older
 * code could not read any more bumps it.
 *
 * Version 2 added `updatedAt` (ADR-0010). Version 3 split the old `loop` kind
 * into `prompt-loop` and reserved `cmd-loop`, so a version 1 or 2 document still
 * loads: a record from before recency takes its own `createdAt`, and an old
 * `loop` reads as an prompt loop. Version 4 implemented the `cmd-loop` arm with its
 * fire history and added the parent link a fire child carries. Version 5 adds
 * the `chain` arm and the three statuses its steps use (`waiting`, `skipped`,
 * `stopped`), and separates the parent link from the fire link, so a step can
 * name its chain without claiming to be a fire. Version 6 adds the `event-loop`
 * arm (ADR-0036, ADR-0056): a standing wake-source listener with a trigger source
 * and a listening intent but no schedule, sharing the prompt-led fields with a
 * prompt loop. Every older version still loads — each one only added arms, fields
 * and statuses, so nothing a reader knew before is spelled differently now — and
 * saving writes version 6.
 */
export const TASK_FILE_VERSION = 6;

/** One session's task records as they are stored. */
export interface TaskFile {
  readonly version: number;
  readonly tasks: readonly Task[];
}

/**
 * One record, checked for everything shared plus the fields of its arm. Every
 * arm is strict here: a scheduled loop record without its schedule, or a cmd loop
 * without its command, is corruption, not an older generation to guess at. `legacyKind`
 * is true only for a version 1 or 2 document, where `loop` still names what is
 * now an prompt loop.
 */
function parseTask(value: unknown, legacyKind: boolean): Task | undefined {
  if (!isObject(value)) return undefined;
  // The old kind is translated before the module is looked up so the rest of the
  // parser only ever sees the current vocabulary.
  const kind = value.kind === "loop" && legacyKind ? "prompt-loop" : value.kind;
  if (typeof value.id !== "string" || value.id.length === 0) return undefined;
  if (typeof value.name !== "string") return undefined;
  if (!isStatus(value.status)) return undefined;
  if (typeof value.createdAt !== "number" || !Number.isFinite(value.createdAt)) return undefined;
  if (value.updatedAt !== undefined && !isFiniteNumber(value.updatedAt)) return undefined;
  // A version 1 record predates the field; creating it is then the last thing
  // known to have happened to it (ADR-0010).
  const updatedAt = isFiniteNumber(value.updatedAt) ? value.updatedAt : value.createdAt;
  if (value.endedAt !== undefined && typeof value.endedAt !== "number") return undefined;
  // Everything shared is now checked; the fields left are the arm's own, and the
  // module that knows them is the one registered for this kind (ADR-0041).
  return kindFor(kind)?.decode(value, updatedAt);
}

/**
 * The records of one generation, or `undefined` when the document is unusable.
 * Exported for the retention sweep, which must tell an empty session from an
 * unreadable one but must not repair what it reads.
 */
export function parseTaskFile(text: string): Task[] | undefined {
  let document: unknown;
  try {
    document = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isObject(document)) return undefined;
  // Every earlier version is readable, because each one only added arms, fields
  // and statuses: a version 1 or 2 record takes its own `createdAt` as recency and
  // an old `loop` reads as an prompt loop, versions 3 and 4 are the shapes before
  // cmd loops and before chains, and version 5 is the shape before event loops. A
  // newer, unknown version cannot be guessed at,
  // so the earlier generation is the safer answer.
  const version = document.version;
  if (!isCount(version) || version < 1 || version > TASK_FILE_VERSION) {
    return undefined;
  }
  if (!Array.isArray(document.tasks)) return undefined;
  // Only a document older than version 3 may still spell the kind `loop`.
  const legacyKind = version < 3;

  const records: Task[] = [];
  for (const entry of document.tasks) {
    const record = parseTask(entry, legacyKind);
    // One unreadable record makes the whole generation untrustworthy: the
    // fallback copy is a complete earlier document, not a patch.
    if (record === undefined) return undefined;
    records.push(record);
  }
  return records;
}

function serialize(tasks: readonly Task[]): string {
  const document: TaskFile = { version: TASK_FILE_VERSION, tasks };
  return `${JSON.stringify(document, null, 2)}\n`;
}

interface Generation {
  readonly text: string;
  readonly records: Task[];
}

/**
 * How many times a whole generation is written before the store lets it go. A
 * finished task writes once, so a write that gives up leaves the file behind
 * for good — three attempts cover a scan, a lock and a slow directory entry.
 */
const WRITE_ATTEMPTS = 3;
/** Base pause between two writes of the same generation; it grows by attempt. */
const WRITE_RETRY_MS = 50;

/** Wait without a timer handle of its own in the caller's hands. */
function pause(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** Everything a caller may tune about the store; production uses the defaults. */
export interface TaskStoreOptions {
  /** Clock seam for tests; dates the records found still running at load. */
  now?: () => number;
}

/**
 * What a restart leaves of a record that still said `running`. A process cannot
 * outlive the process that wrote it, so nothing here adopts or signals a pid: the
 * stale pid is dropped and the record says `interrupted`. A loop owns no process of
 * its own, so its schedule survives — but the turn or the fire that was in flight
 * does not. Which arm does what is the arm's own answer (ADR-0041).
 */
function repairRecord(record: Task, at: number): Task {
  return TASK_KINDS[record.kind].repair(record, at);
}

/**
 * The second pass over a whole generation, run once after every record was
 * repaired. A chain ends because its steps did, which no per-record hook can see,
 * so the kinds with such an ending contribute here (see `TaskKindRecord.settle`).
 */
function settleRecords(records: readonly Task[], at: number): Task[] {
  let settled: Task[] = [...records];
  for (const arm of Object.values(TASK_KINDS)) {
    if (arm.settle !== undefined) settled = arm.settle(settled, at);
  }
  return settled;
}

/**
 * The records of one session as files next to its output: `tasks.json` plus the
 * previous generation beside it.
 */
export class TaskStore {
  private readonly directory: string;
  private readonly now: () => number;
  /**
   * The last generation this store read or wrote. On the next write it becomes
   * `.prev`, so the fallback copy is always a document that once parsed.
   */
  private lastGeneration: string | undefined;
  /** Queued writes; each update waits for the one before it. */
  /** The write in flight, if any; a save joins it instead of queueing behind it. */
  private writes: Promise<void> | undefined;
  /** The newest generation waiting to be written; older ones are superseded. */
  private pending: string | undefined;
  /**
   * The directory, made on first use. A session that never records anything
   * leaves the filesystem exactly as it was, so merely opening pi in a project
   * does not create `.pi/tasks/<session>` for nobody to read.
   */
  private directoryReady: Promise<void> | undefined;

  constructor(directory: string, options: TaskStoreOptions = {}) {
    this.directory = directory;
    this.now = options.now ?? Date.now;
  }

  /**
   * Every record the file holds, oldest first, or an empty list before the first
   * write. A corrupt current file falls back to the previous generation; when
   * neither is readable the session simply has no history, and pi keeps running.
   */
  async load(): Promise<Task[]> {
    const at = this.now();
    const current = await this.readGeneration(taskRecordPath(this.directory));
    if (current !== undefined) {
      this.lastGeneration = current.text;
      return settleRecords(
        current.records.map((record) => repairRecord(record, at)),
        at,
      );
    }

    const previous = await this.readGeneration(previousTaskRecordPath(this.directory));
    if (previous !== undefined) {
      this.lastGeneration = previous.text;
      return settleRecords(
        previous.records.map((record) => repairRecord(record, at)),
        at,
      );
    }

    this.lastGeneration = undefined;
    return [];
  }

  /**
   * Make the session directory, once. The write paths call this themselves, so
   * a caller only needs it when it writes into the directory by another route —
   * a process's output file is opened by the spawn, not by {@link save}.
   *
   * A failure is not remembered: the next attempt tries again, and the records
   * in memory are already correct.
   */
  ensureDirectory(): Promise<void> {
    const ready = this.directoryReady;
    if (ready !== undefined) return ready;
    const made = mkdir(this.directory, { recursive: true }).then(
      () => undefined,
      (error: unknown) => {
        this.directoryReady = undefined;
        throw error;
      },
    );
    this.directoryReady = made;
    return made;
  }

  /**
   * Replace the file with this set of records, keeping the last good generation
   * as `.prev`. Updates are queued, so two writes in a row cannot interleave
   * their temp files and hand each other a half-written document.
   *
   * Persistence is best effort: a full disk must not fail a task that is already
   * running, so a write error is swallowed rather than thrown at the session.
   */
  save(tasks: readonly Task[]): Promise<void> {
    // Only the newest state is worth writing: a burst of updates (a step ending
    // while a loop fires) would otherwise pay a flush per generation, and on a
    // machine where flushing is slow the last one lands late enough to look
    // lost. Coalescing keeps the promise meaning what callers need — "at least
    // this state, or a newer one, is on disk when I resume".
    this.pending = serialize(tasks);
    if (this.writes === undefined) {
      this.writes = this.drain().finally(() => {
        this.writes = undefined;
      });
    }
    return this.writes;
  }

  /** Write the newest pending generation until none is left. */
  private async drain(): Promise<void> {
    while (this.pending !== undefined) {
      const generation = this.pending;
      this.pending = undefined;
      await this.writeGeneration(generation);
    }
  }

  private async writeGeneration(generation: string): Promise<void> {
    // A rename over a record that another process has open fails on Windows, and
    // a task that just finished may never write again: retry the same generation
    // a few times before letting it go, or a transient lock would leave the file
    // a generation behind for the rest of the session.
    for (let attempt = 1; ; attempt += 1) {
      try {
        // Both generation files land here, so the directory exists before the
        // first one is written. A prompt loop's prompt file is written into the
        // same directory and creates it too (prompt-file.ts), so creation is
        // shared: `mkdir` is recursive and either writer may arrive first.
        await this.ensureDirectory();
        if (this.lastGeneration !== undefined && this.lastGeneration !== generation) {
          await writeAtomic(previousTaskRecordPath(this.directory), this.lastGeneration);
        }
        await writeAtomic(taskRecordPath(this.directory), generation);
        this.lastGeneration = generation;
        return;
      } catch {
        if (attempt >= WRITE_ATTEMPTS) {
          // The records stay correct in memory; a later save starts over.
          return;
        }
        await pause(WRITE_RETRY_MS * attempt);
      }
    }
  }

  private async readGeneration(path: string): Promise<Generation | undefined> {
    let text: string;
    try {
      text = await readFile(path, "utf8");
    } catch {
      return undefined;
    }
    const records = parseTaskFile(text);
    return records === undefined ? undefined : { text, records };
  }
}
