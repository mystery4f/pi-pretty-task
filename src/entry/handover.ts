/**
 * The handover on `/reload` (ADR-0046): the load that leaves parks the runtime it
 * can no longer speak for, and the load that arrives in the same session takes it
 * over.
 *
 * pi invalidates a whole extension instance on a reload and evaluates the module
 * again, so the instance that left stays alive in memory — still supervising its
 * processes, still saving — while the new one loads the same records, repairs the
 * running ones and saves over them. Two writers, two copies of one file. The slot
 * is the one place both loads can reach: it lives on `globalThis`, because nothing
 * module-level survives the second evaluation.
 *
 * The slot is keyed by the session's state directory. A process may hold more
 * than one session, and a runtime is handed only to the load that replaces it in
 * its own session.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import type { SessionNotice } from "../ui/notification.js";

/** What the handover needs of each part of a runtime: that it can let go. */
export interface LetGo {
  /** Stop owning the session: nothing is written, ended or started from here on. */
  release(): void;
}

/** The part of one load that outlives it: the records and the processes it still supervises. */
export interface ParkedRuntime {
  readonly sessions: LetGo;
  readonly processes: LetGo;
}

interface Parked<R> {
  readonly fingerprint: string;
  readonly runtime: R;
  /** Notices the parked load could not deliver; the load that takes over sends them. */
  readonly notices: SessionNotice[];
}

/** One parked runtime per session state directory. */
export type HandoverSlot<R> = Map<string, Parked<R>>;

export interface HandoverOptions<R> {
  /** Identifies the code this load ran; a runtime built by other code is let go of. */
  readonly fingerprint: string;
  /** The slot to use; defaults to the one every load of the process shares. */
  readonly slot?: HandoverSlot<R>;
}

const SLOT_KEY = "pi-pretty-task.handover";

function processSlot<R>(): HandoverSlot<R> {
  const holder = globalThis as typeof globalThis & Record<string, unknown>;
  const existing = holder[SLOT_KEY];
  if (existing !== undefined) return existing as HandoverSlot<R>;
  const slot = new Map() as HandoverSlot<R>;
  holder[SLOT_KEY] = slot;
  return slot;
}

export class Handover<R extends ParkedRuntime> {
  private readonly fingerprint: string;
  private readonly slot: HandoverSlot<R>;

  constructor(options: HandoverOptions<R>) {
    this.fingerprint = options.fingerprint;
    this.slot = options.slot ?? processSlot<R>();
  }

  /**
   * The load that is leaving: leave the runtime here for the load that replaces
   * it in this session. A runtime parked before and never taken is let go of
   * first, so nothing is ever left with two owners.
   */
  park(key: string, runtime: R): void {
    const untaken = this.slot.get(key);
    if (untaken !== undefined) releaseRuntime(untaken.runtime);
    this.slot.set(key, { fingerprint: this.fingerprint, runtime, notices: [] });
  }

  /**
   * The load that arrives in a session: what was parked for it, when it runs the
   * code that parked it. Other code's runtime is let go of — its processes finish
   * on their own, and this load's records say so — and nothing is answered.
   */
  claim(
    key: string,
  ): { readonly runtime: R; readonly notices: readonly SessionNotice[] } | undefined {
    const parked = this.slot.get(key);
    if (parked === undefined) return undefined;
    this.slot.delete(key);
    if (parked.fingerprint !== this.fingerprint) {
      releaseRuntime(parked.runtime);
      return undefined;
    }
    return { runtime: parked.runtime, notices: parked.notices };
  }

  /**
   * A notice the parked load could not deliver. The load that takes over sends it;
   * when nothing is parked for the session there is nobody to hand it to.
   */
  stash(key: string, notice: SessionNotice): void {
    this.slot.get(key)?.notices.push(notice);
  }

  /**
   * The load that is leaving cannot finish the handover — its bounded shutdown wait
   * ran out (ticket #76). Stop owning the runtime here instead of parking it: its
   * processes finish on their own, and the load that arrives repairs the records as
   * after a restart (ADR-0007), so they stay visibly `interrupted`.
   */
  letGo(runtime: R): void {
    releaseRuntime(runtime);
  }
}

function releaseRuntime(runtime: ParkedRuntime): void {
  runtime.sessions.release();
  runtime.processes.release();
}
