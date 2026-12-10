/**
 * One file written so a reader never sees half of it: a temp file beside the
 * target, then a rename that waits out a Windows share still holding the target.
 *
 * The record store and a prompt loop's prompt file both write this way, so the
 * primitive lives here rather than in either caller (ADR-0024). Atomicity is the
 * promise, not durability: a power cut may lose the newest write, which is a
 * state the record loader already answers by rebuilding.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { randomBytes } from "node:crypto";
import { open, rename, unlink } from "node:fs/promises";

/**
 * Where one write's temp file sits: beside the target, so the rename that lands the
 * write never crosses a volume, and unique per call and per process instance, so two
 * writers of one record file cannot share it. Two writers are a normal state of the
 * world after a reload (ADR-0046): with one deterministic `<target>.tmp`, one writer's
 * rename lands the other writer's bytes and the second rename finds nothing to move.
 * The process id separates two hubs; the counter separates two writes inside one,
 * and starts over when a reload re-evaluates this module — the extra random segment
 * covers that window too.
 */
function uniqueTempPathFor(path: string): string {
  nextTempSeq += 1;
  const random = randomBytes(4).toString("hex");
  return `${path}.${process.pid}.${random}.${nextTempSeq}.tmp`;
}

let nextTempSeq = 0;

/**
 * The generator of a write's temp path. A test that forces a write to fail
 * has to name the file the writer is about to open, which is otherwise unguessable
 * by design; nothing outside the tests replaces it.
 */
let tempPathFor = uniqueTempPathFor;

/** Test seam for forcing a write to fail; `undefined` restores the unique default. */
export function setTempPathForTest(next?: (path: string) => string): void {
  tempPathFor = next ?? uniqueTempPathFor;
}

/** Write one file in a way a reader never sees half of it. */
export async function writeAtomic(path: string, data: string): Promise<void> {
  const tempPath = tempPathFor(path);
  let landed = false;
  try {
    const handle = await open(tempPath, "w");
    try {
      await handle.writeFile(data, "utf8");
    } finally {
      await handle.close();
    }
    // Atomicity, not durability: rename is what stops a reader seeing half a file,
    // and that is the only promise this record needs. A power cut may lose the
    // newest generation, which the loader already treats as "no record" and
    // rebuilds — while an explicit flush costs a real FlushFileBuffers per write,
    // slow enough on a scanned Windows volume to make the newest generation look
    // lost while it is still queued behind the last one.
    await renameWithRetry(tempPath, path);
    landed = true;
  } finally {
    // A write that did not land takes its own temp file with it: a name shared by two
    // writers used to leave the cleanup to the next writer's rename (ticket #77).
    if (!landed) await discardQuietly(tempPath);
  }
}

async function discardQuietly(path: string): Promise<void> {
  try {
    await unlink(path);
  } catch {
    // Never created, or a scanner holds it: either way there is nothing to do.
  }
}

/** How often a busy directory entry is retried before the write gives up. */
const RENAME_ATTEMPTS = 10;
/** Long enough for a scan or a polling reader to let go, short enough to be invisible. */
const RENAME_DELAY_MS = 10;

export interface RenameRetryOptions {
  readonly attempts?: number;
  readonly delayMs?: number;
  /** Seams for the retry's own test; production uses the real rename and timer. */
  readonly renameImpl?: typeof rename;
  readonly sleep?: (ms: number) => Promise<void>;
}

/**
 * Rename a file into place, waiting out a Windows share that is still open.
 *
 * POSIX renames over a file another process is reading without complaint; Windows
 * refuses with `EPERM` or `EBUSY` until every handle on that file closes — a
 * reader polling the record, a virus scanner, another pi session. Without a retry
 * the writer sees a generation that never lands, which is how `task-persistence`
 * timed out on the Windows runner. The delay is short because the holder is
 * usually a read that started microseconds ago.
 *
 * Exported for the retry's own test; no caller outside this module needs it.
 */
export async function renameWithRetry(
  from: string,
  to: string,
  options: RenameRetryOptions = {},
): Promise<void> {
  const attempts = options.attempts ?? RENAME_ATTEMPTS;
  const delayMs = options.delayMs ?? RENAME_DELAY_MS;
  const renameImpl = options.renameImpl ?? rename;
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  for (let attempt = 1; ; attempt += 1) {
    try {
      await renameImpl(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      const busy = code === "EPERM" || code === "EACCES" || code === "EBUSY";
      if (!busy || attempt >= attempts) throw error;
      await sleep(delayMs);
    }
  }
}
