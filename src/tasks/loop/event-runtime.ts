/**
 * Event-loop runtime: per-session source watches, listen/unlisten ref-counting,
 * the busy suspend queue and the 30-second catch-up floor (ADR-0056).
 *
 * There is no machine lease. A session listens to a source for as long as at
 * least one event loop in it is listening; the watch starts with the first and
 * stops with the last. Presence files record who is listening for other
 * sessions and the panel, and dead process ids are pruned when read.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import {
  type LoadedWakeSource,
  loadWakeSources,
  readWakePresence,
  removeWakePresence,
  WakeDedupeRing,
  type WakeEvent,
  type WakeSourcesSnapshot,
  writeWakePresence,
} from "../../sources/index.js";
import type { TaskScope } from "../base/runtime-state.js";
import {
  LoopInputError,
  type LoopTasks,
  type LoopTaskView,
  MIN_FIRE_GAP_MS,
} from "./loop-tasks.js";
import type { WakeDesk } from "./wake-desk.js";
import { appendPendingWake } from "./wake-event.js";

interface WatchEntry {
  readonly source: LoadedWakeSource;
  readonly loopIds: Set<string>;
}

interface SessionRuntime {
  readonly scope: TaskScope;
  snapshot?: WakeSourcesSnapshot;
  readonly watches: Map<string, WatchEntry>;
  closed: boolean;
}

export interface EventRuntimeOptions {
  readonly loops: LoopTasks;
  readonly wakes: WakeDesk;
  readonly agentDir: string;
  readonly projectDir?: string;
  readonly now?: () => number;
  readonly log?: (message: string) => void;
  /** Test seam replacing disk discovery; defaults to the real loader. */
  readonly loadSources?: typeof loadWakeSources;
}

function sessionKey(scope: TaskScope): string {
  return `${scope.cwd}\u0000${scope.sessionId}`;
}

function loopKey(scope: TaskScope, id: string): string {
  return `${sessionKey(scope)}\u0000${id}`;
}

export class EventRuntime {
  private readonly loops: LoopTasks;
  private readonly wakes: WakeDesk;
  private readonly agentDir: string;
  private readonly projectDir: string | undefined;
  private readonly now: () => number;
  private readonly log: (message: string) => void;
  private readonly loadSources: typeof loadWakeSources;
  private readonly sessions = new Map<string, SessionRuntime>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly inFlight = new Set<string>();
  private readonly lastFireAt = new Map<string, number>();
  private serial: Promise<void> = Promise.resolve();
  private readonly queue: Array<{
    readonly session: SessionRuntime;
    readonly sourceId: string;
    readonly event: WakeEvent;
  }> = [];
  private queued = false;

  constructor(options: EventRuntimeOptions) {
    this.loops = options.loops;
    this.wakes = options.wakes;
    this.agentDir = options.agentDir;
    this.projectDir = options.projectDir;
    this.now = options.now ?? Date.now;
    this.log = options.log ?? (() => undefined);
    this.loadSources = options.loadSources ?? loadWakeSources;
  }

  /**
   * Load this scope's sources and restore every loop that was left listening.
   * The restore is listening intent only: a fresh watch establishes whatever
   * baseline its source defines and never replays old events.
   */
  async attach(scope: TaskScope): Promise<void> {
    const session = this.sessionFor(scope);
    await this.ensureSnapshot(session);
    const views = await this.loops.list(scope);
    for (const view of views) {
      const task = view.task;
      if (task.kind !== "event-loop" || !task.listening) continue;
      try {
        await this.subscribe(session, task.id, task.trigger.source);
        await this.writePresence(session, task.trigger.source);
        if (task.lastFireAt !== undefined) {
          this.lastFireAt.set(loopKey(scope, task.id), task.lastFireAt);
        }
        if ((task.pendingWakeCount ?? 0) > 0) {
          this.scheduleCatchUp(session, task.id, task.trigger.source);
        }
      } catch (error) {
        this.log(`could not restore event loop ${task.id}: ${String(error)}`);
      }
    }
    await readWakePresence(this.agentDir, { prune: true }).catch(() => []);
  }

  /** Explicit listen: idempotent, ref-counted, starts the source watch on first listener. */
  async listen(scope: TaskScope & { readonly id: string }): Promise<LoopTaskView | undefined> {
    const session = this.sessionFor(scope);
    const view = await this.loops.get(scope, scope.id);
    if (view === undefined) return undefined;
    const task = view.task;
    if (task.kind !== "event-loop") {
      throw new LoopInputError(
        "Only an event loop listens; a scheduled loop fires on its own schedule.",
      );
    }
    const sourceId = task.trigger.source;
    const snapshot = await this.ensureSnapshot(session);
    if (!snapshot.loaded.some((candidate) => candidate.id === sourceId)) {
      const available = snapshot.loaded.map((candidate) => candidate.id);
      const names = available.length > 0 ? available.join(", ") : "none";
      throw new LoopInputError(
        `Wake source "${sourceId}" is not loaded in this session; loaded sources: ${names}.`,
      );
    }
    const updated = await this.loops.setListening({ ...scope }, true);
    await this.subscribe(session, scope.id, sourceId);
    await this.writePresence(session, sourceId);
    if (updated?.task.kind === "event-loop") {
      if (updated.task.lastFireAt !== undefined) {
        this.lastFireAt.set(loopKey(scope, scope.id), updated.task.lastFireAt);
      }
      if ((updated.task.pendingWakeCount ?? 0) > 0) {
        this.scheduleCatchUp(session, scope.id, sourceId);
      }
    }
    await readWakePresence(this.agentDir, { prune: true }).catch(() => []);
    return updated;
  }

  /** Stop listening for one loop; the source stops when its last listener leaves. */
  async unlisten(scope: TaskScope & { readonly id: string }): Promise<LoopTaskView | undefined> {
    const session = this.sessionFor(scope);
    const view = await this.loops.get(scope, scope.id);
    if (view === undefined) return undefined;
    const task = view.task;
    if (task.kind !== "event-loop") {
      throw new LoopInputError(
        "Only an event loop listens; a scheduled loop fires on its own schedule.",
      );
    }
    const sourceId = task.trigger.source;
    const updated = await this.loops.setListening({ ...scope }, false);
    const stopped = await this.removeSubscription(session, scope.id, sourceId);
    if (stopped) {
      await removeWakePresence(this.agentDir, sourceId, session.scope.sessionId).catch(
        () => undefined,
      );
    }
    return updated;
  }

  /** A loop ended (complete, maxFires or expiry): stop listening for it and clear its presence. */
  async releaseEndedLoop(scope: TaskScope, id: string): Promise<void> {
    const view = await this.loops.get(scope, id);
    if (view?.task.kind !== "event-loop") return;
    if (view.task.status === "running" || view.task.status === "paused") return;
    if (view.task.listening) await this.loops.setListening({ ...scope, id }, false);
    const session = this.sessions.get(sessionKey(scope));
    if (session === undefined) return;
    const sourceId = view.task.trigger.source;
    const stopped = await this.removeSubscription(session, id, sourceId);
    if (stopped) {
      await removeWakePresence(this.agentDir, sourceId, session.scope.sessionId).catch(
        () => undefined,
      );
    }
  }

  /** A loop was deleted: release its subscription and presence without touching other loops. */
  async releaseLoop(id: string): Promise<void> {
    for (const session of this.sessions.values()) {
      const sourceIds = [...session.watches.keys()];
      for (const sourceId of sourceIds) {
        const watch = session.watches.get(sourceId);
        if (watch === undefined || !watch.loopIds.has(id)) continue;
        const stopped = await this.removeSubscription(session, id, sourceId);
        if (stopped) {
          await removeWakePresence(this.agentDir, sourceId, session.scope.sessionId).catch(
            () => undefined,
          );
        }
      }
    }
  }

  /** The agent settled: clear in-flight markers and deliver any suspended event wakes. */
  async settled(): Promise<void> {
    this.inFlight.clear();
    for (const session of [...this.sessions.values()]) {
      if (session.closed) continue;
      const targets: Array<{ id: string; sourceId: string }> = [];
      for (const [sourceId, watch] of session.watches) {
        for (const id of watch.loopIds) targets.push({ id, sourceId });
      }
      for (const target of targets) {
        await this.tryCatchUp(session, target.id, target.sourceId);
      }
    }
  }

  /** Stop every watch, clear timers and delete this session's presence records. */
  async shutdown(): Promise<void> {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    this.inFlight.clear();
    this.lastFireAt.clear();
    for (const session of this.sessions.values()) {
      session.closed = true;
      for (const [sourceId, watch] of session.watches) {
        await watch.source.stop().catch(() => undefined);
        await removeWakePresence(this.agentDir, sourceId, session.scope.sessionId).catch(
          () => undefined,
        );
      }
      session.watches.clear();
      session.snapshot = undefined;
    }
    this.sessions.clear();
  }

  private sessionFor(scope: TaskScope): SessionRuntime {
    const key = sessionKey(scope);
    let session = this.sessions.get(key);
    if (session === undefined) {
      session = { scope, watches: new Map(), closed: false };
      this.sessions.set(key, session);
    }
    return session;
  }

  private async ensureSnapshot(session: SessionRuntime): Promise<WakeSourcesSnapshot> {
    if (session.snapshot !== undefined) return session.snapshot;
    session.snapshot = await this.loadSources({
      projectDir: this.projectDir ?? session.scope.cwd,
      agentDir: this.agentDir,
      sessionId: session.scope.sessionId,
      now: this.now,
      log: this.log,
    });
    return session.snapshot;
  }

  private async subscribe(
    session: SessionRuntime,
    loopId: string,
    sourceId: string,
  ): Promise<void> {
    let watch = session.watches.get(sourceId);
    if (watch === undefined) {
      const snapshot = await this.ensureSnapshot(session);
      const handle = snapshot.loaded.find((candidate) => candidate.id === sourceId);
      if (handle === undefined) {
        throw new LoopInputError(
          `Wake source "${sourceId}" is not loaded in this session; check the source files before listening.`,
        );
      }
      watch = { source: handle, loopIds: new Set() };
      session.watches.set(sourceId, watch);
      watch.loopIds.add(loopId);
      handle.start((event) => {
        this.enqueue(session, sourceId, event);
      });
      return;
    }
    watch.loopIds.add(loopId);
  }

  private async removeSubscription(
    session: SessionRuntime,
    loopId: string,
    sourceId: string,
  ): Promise<boolean> {
    const key = loopKey(session.scope, loopId);
    const timer = this.timers.get(key);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.timers.delete(key);
    }
    this.inFlight.delete(key);
    const watch = session.watches.get(sourceId);
    if (watch === undefined) return false;
    watch.loopIds.delete(loopId);
    if (watch.loopIds.size > 0) return false;
    session.watches.delete(sourceId);
    session.snapshot = undefined;
    await watch.source.stop().catch(() => undefined);
    return true;
  }

  private async writePresence(session: SessionRuntime, sourceId: string): Promise<void> {
    await writeWakePresence(this.agentDir, {
      sessionId: session.scope.sessionId,
      pid: process.pid,
      sourceId,
    }).catch(() => undefined);
  }

  private enqueue(session: SessionRuntime, sourceId: string, event: WakeEvent): void {
    this.queue.push({ session, sourceId, event });
    if (this.queued) return;
    this.queued = true;
    queueMicrotask(() => {
      this.queued = false;
      const batch = this.queue.splice(0);
      const task = this.serial.then(() => this.dispatch(batch));
      this.serial = task.catch((error: unknown) => {
        this.log(`event dispatch failed: ${String(error)}`);
      });
    });
  }

  private async dispatch(
    batch: ReadonlyArray<{
      readonly session: SessionRuntime;
      readonly sourceId: string;
      readonly event: WakeEvent;
    }>,
  ): Promise<void> {
    const groups = new Map<
      string,
      { session: SessionRuntime; sourceId: string; events: WakeEvent[] }
    >();
    for (const item of batch) {
      if (item.session.closed) continue;
      const key = `${sessionKey(item.session.scope)}\u0000${item.sourceId}`;
      const group = groups.get(key);
      if (group === undefined) {
        groups.set(key, {
          session: item.session,
          sourceId: item.sourceId,
          events: [item.event],
        });
      } else {
        group.events.push(item.event);
      }
    }
    for (const group of groups.values()) {
      const watch = group.session.watches.get(group.sourceId);
      if (watch === undefined) continue;
      for (const loopId of [...watch.loopIds]) {
        await this.handleEvent(group.session, loopId, group.sourceId, group.events);
      }
    }
  }

  private async handleEvent(
    session: SessionRuntime,
    loopId: string,
    sourceId: string,
    events: readonly WakeEvent[],
  ): Promise<void> {
    const view = await this.loops.get(session.scope, loopId);
    if (view === undefined) return;
    const task = view.task;
    if (task.kind !== "event-loop") return;
    if (!task.listening || task.status !== "running") return;

    const ring = WakeDedupeRing.fromJSON(task.dedupeWindow);
    const accepted: WakeEvent[] = [];
    for (const event of events) {
      if (ring.accept(event.key)) accepted.push(event);
    }
    if (accepted.length === 0) return;
    const window = ring.serialize();
    const at = this.now();
    const eventAt = accepted[accepted.length - 1]?.at ?? at;
    const keys = accepted.map((event) => event.key);
    const key = loopKey(session.scope, loopId);
    const last = this.lastFireAt.get(key);
    const gapOpen = last === undefined || at - last >= MIN_FIRE_GAP_MS;
    const pending = (task.pendingWakeCount ?? 0) > 0;
    if (pending || this.wakes.isBusy() || this.inFlight.has(key) || !gapOpen) {
      const merged = appendPendingWake(
        { keys: task.pendingWakeKeys ?? [], count: task.pendingWakeCount ?? 0 },
        keys,
      );
      await this.loops.recordEventSuspend({
        ...session.scope,
        id: loopId,
        window,
        lastEventAt: eventAt,
        pendingKeys: merged.keys,
        pendingCount: merged.count,
      });
      this.scheduleCatchUp(session, loopId, sourceId);
      return;
    }
    await this.deliver(session, loopId, sourceId, keys, keys.length, window, eventAt);
  }
  private scheduleCatchUp(session: SessionRuntime, loopId: string, _sourceId: string): void {
    const key = loopKey(session.scope, loopId);
    const existing = this.timers.get(key);
    if (existing !== undefined) clearTimeout(existing);
    const last = this.lastFireAt.get(key);
    const due = last === undefined ? 0 : last + MIN_FIRE_GAP_MS;
    const delay = Math.max(0, due - this.now());
    const timer = setTimeout(() => {
      this.timers.delete(key);
      void this.tryCatchUp(session, loopId, _sourceId).catch((error: unknown) => {
        this.log(`event catch-up failed: ${String(error)}`);
      });
    }, delay);
    timer.unref?.();
    this.timers.set(key, timer);
  }

  private async tryCatchUp(
    session: SessionRuntime,
    loopId: string,
    sourceId: string,
  ): Promise<void> {
    if (session.closed) return;
    const key = loopKey(session.scope, loopId);
    if (this.wakes.isBusy() || this.inFlight.has(key)) return;
    const view = await this.loops.get(session.scope, loopId);
    if (view === undefined) return;
    const task = view.task;
    if (task.kind !== "event-loop" || !task.listening || task.status !== "running") return;
    const total = task.pendingWakeCount ?? 0;
    if (total <= 0) return;
    const now = this.now();
    const last = this.lastFireAt.get(key);
    if (last !== undefined && now < last + MIN_FIRE_GAP_MS) {
      this.scheduleCatchUp(session, loopId, sourceId);
      return;
    }
    await this.deliver(
      session,
      loopId,
      sourceId,
      task.pendingWakeKeys ?? [],
      total,
      task.dedupeWindow ?? [],
      task.lastEventAt ?? now,
    );
  }

  private async deliver(
    session: SessionRuntime,
    loopId: string,
    sourceId: string,
    keys: readonly string[],
    total: number,
    window: readonly string[],
    lastEventAt: number,
  ): Promise<void> {
    const key = loopKey(session.scope, loopId);
    this.inFlight.add(key);
    this.lastFireAt.set(key, this.now());
    try {
      const view = await this.loops.wakeEvent({
        ...session.scope,
        id: loopId,
        source: sourceId,
        keys,
        total,
        window,
        lastEventAt,
      });
      await this.wakes.flush();
      if (
        view?.task.kind === "event-loop" &&
        view.task.status !== "running" &&
        view.task.status !== "paused"
      ) {
        await this.releaseEndedLoop(session.scope, loopId);
      }
    } finally {
      this.inFlight.delete(key);
    }
  }
}
