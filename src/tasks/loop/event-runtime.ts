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
  boundWakePayload,
  effectiveWakeParams,
  type LoadedWakeSource,
  loadWakeSources,
  readWakePresence,
  removeWakePresence,
  sanitizeWakeKey,
  serializeWakePayload,
  WAKE_DETAIL_MAX_CHARS,
  WakeDedupeRing,
  type WakeEmitDiscard,
  type WakeEvent,
  type WakeHistoryEntry,
  type WakeHistoryOutcome,
  WakeHistoryStore,
  type WakeLoopOutcome,
  type WakePresenceRecord,
  type WakeSourceEntry,
  type WakeSourceEntryStatus,
  type WakeSourceLayer,
  type WakeSourcesSnapshot,
  type WorkspaceDependenciesResult,
  wakeExclusiveNotice,
  writeWakePresence,
} from "../../sources/index.js";
import { wakeInstanceKey, wakeInstanceLabel } from "../../sources/params.js";
import type { TaskScope } from "../base/runtime-state.js";
import {
  LoopInputError,
  type LoopTasks,
  type LoopTaskView,
  MIN_FIRE_GAP_MS,
} from "./loop-tasks.js";
import type { WakeDesk } from "./wake-desk.js";
import { appendPendingWake } from "./wake-event.js";

interface InstanceIdentity {
  readonly key: string;
  readonly sourceId: string;
  readonly canonicalParams?: string;
  readonly params?: Record<string, unknown>;
  readonly label: string;
}

interface WatchEntry {
  readonly identity: InstanceIdentity;
  readonly source: LoadedWakeSource;
  readonly loopIds: Set<string>;
}

type TaskIdentityResult =
  | { readonly ok: true; readonly identity: InstanceIdentity }
  | { readonly ok: false; readonly reason: string };

function identityFromEffective(
  sourceId: string,
  effective: {
    readonly params?: Readonly<Record<string, unknown>>;
    readonly canonicalParams?: string;
  },
): InstanceIdentity {
  const canonical = effective.canonicalParams;
  if (canonical === undefined) return { key: sourceId, sourceId, label: sourceId };
  const params = effective.params === undefined ? undefined : { ...effective.params };
  return {
    key: wakeInstanceKey(sourceId, canonical),
    sourceId,
    canonicalParams: canonical,
    ...(params === undefined ? {} : { params }),
    label: wakeInstanceLabel(sourceId, canonical),
  };
}

function identityForTask(
  task: {
    readonly trigger: { readonly source: string };
    readonly params?: Record<string, unknown>;
  },
  handle: LoadedWakeSource | undefined,
): TaskIdentityResult {
  const effective = effectiveWakeParams(handle?.params, task.params);
  if (!effective.ok) return { ok: false, reason: effective.reason };
  return {
    ok: true,
    identity: identityFromEffective(task.trigger.source, effective),
  };
}
interface SessionRuntime {
  readonly scope: TaskScope;
  snapshot?: WakeSourcesSnapshot;
  readonly watches: Map<string, WatchEntry>;
  closed: boolean;
  readonly pendingPayloads: Map<string, Map<string, WakeEvent>>;
}

interface HistoryDraft {
  readonly at: number;
  readonly source: string;
  readonly key: string;
  readonly outcomes: WakeLoopOutcome[];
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

/** One on-demand detail lookup returned to pretty_task_wake_detail. */
export interface WakeDetailResult {
  readonly source: string;
  readonly key: string;
  readonly payload: string;
  readonly truncated: boolean;
}

export interface WakeSourceListing {
  readonly id?: string;
  readonly layer: WakeSourceLayer;
  readonly file?: string;
  readonly status: WakeSourceEntryStatus;
  readonly describe?: string;
  readonly exclusive?: boolean;
  readonly code?: string;
  readonly reason?: string;
}

export interface WakeSourcesState {
  readonly sources: readonly WakeSourceListing[];
  readonly listeners: readonly WakePresenceRecord[];
  readonly dependencies: readonly WorkspaceDependenciesResult[];
}

function sessionKey(scope: TaskScope): string {
  return `${scope.cwd}\u0000${scope.sessionId}`;
}

function loopKey(scope: TaskScope, id: string): string {
  return `${sessionKey(scope)}\u0000${id}`;
}

/** What one source reload pass changed, in source ids. */
export interface SourceReloadReport {
  readonly ok: boolean;
  readonly error?: string;
  readonly added: readonly string[];
  readonly changed: readonly string[];
  readonly removed: readonly string[];
  readonly unchanged: readonly string[];
  /** Old sources kept running because their replacement failed to load. */
  readonly kept: readonly string[];
  readonly conflicts: readonly string[];
  readonly failures: readonly string[];
  readonly pending: readonly string[];
  readonly notices: readonly string[];
  readonly dependencies: readonly WorkspaceDependenciesResult[];
  readonly listening: readonly string[];
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function describeSourceEntry(entry: WakeSourceEntry): string {
  const where = entry.file ?? entry.id ?? "(unknown)";
  const code = entry.code === undefined ? "" : ` [${entry.code}]`;
  return `${where}:${code} ${entry.reason ?? "skipped"}`;
}

export class EventRuntime {
  private readonly loops: LoopTasks;
  private readonly wakes: WakeDesk;
  private readonly agentDir: string;
  private readonly projectDir: string | undefined;
  private readonly now: () => number;
  private readonly log: (message: string) => void;
  private readonly loadSources: typeof loadWakeSources;
  private readonly history: WakeHistoryStore;
  private readonly sessions = new Map<string, SessionRuntime>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly inFlight = new Set<string>();
  private readonly lastFireAt = new Map<string, number>();
  private serial: Promise<void> = Promise.resolve();
  private readonly queue: Array<{
    readonly session: SessionRuntime;
    readonly instanceKey: string;
    readonly sourceId: string;
    readonly event: WakeEvent;
  }> = [];
  private queued = false;
  private reloadSequence = 0;

  constructor(options: EventRuntimeOptions) {
    this.loops = options.loops;
    this.wakes = options.wakes;
    this.agentDir = options.agentDir;
    this.projectDir = options.projectDir;
    this.now = options.now ?? Date.now;
    this.log = options.log ?? (() => undefined);
    this.loadSources = options.loadSources ?? loadWakeSources;
    this.history = new WakeHistoryStore(options.agentDir, { log: this.log });
  }

  /**
   * Load this scope's sources and restore every loop that was left listening.
   * The restore is listening intent only: a fresh watch establishes whatever
   * baseline its source defines and never replays old events.
   */
  async attach(scope: TaskScope): Promise<void> {
    const session = this.sessionFor(scope);
    const snapshot = await this.ensureSnapshot(session);
    const views = await this.loops.list(scope);
    for (const view of views) {
      const task = view.task;
      if (task.kind !== "event-loop" || !task.listening) continue;
      try {
        const handle = snapshot.loaded.find((source) => source.id === task.trigger.source);
        const resolved = identityForTask(task, handle);
        if (!resolved.ok) throw new Error(resolved.reason);
        const identity = resolved.identity;
        await this.subscribe(session, task.id, identity);
        await this.writePresence(session, identity);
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

  /** The panel's view of source discovery and live listeners, without handles. */
  async wakeSources(scope: TaskScope): Promise<WakeSourcesState> {
    const session = this.sessionFor(scope);
    const snapshot = await this.ensureSnapshot(session);
    const listeners = await readWakePresence(this.agentDir, { prune: true }).catch(() => []);
    return {
      sources: snapshot.entries.map((entry) => ({
        ...(entry.id !== undefined ? { id: entry.id } : {}),
        layer: entry.layer,
        ...(entry.file !== undefined ? { file: entry.file } : {}),
        status: entry.status,
        ...(entry.describe !== undefined ? { describe: entry.describe } : {}),
        ...(entry.exclusive === true ? { exclusive: true } : {}),
        ...(entry.code !== undefined ? { code: entry.code } : {}),
        ...(entry.reason !== undefined ? { reason: entry.reason } : {}),
      })),
      listeners: listeners.map((record) => ({ ...record })),
      dependencies: snapshot.dependencies ?? [],
    };
  }
  /** Wait for this source's history queue and read its sidecar file (ADR-0063). */
  async wakeHistory(_scope: TaskScope, sourceId: string): Promise<readonly WakeHistoryEntry[]> {
    return await this.history.read(sourceId);
  }

  /** Event-loop entries whose outcomes include this loop, read from its trigger source. */
  async loopWakeHistory(scope: TaskScope, loopId: string): Promise<readonly WakeHistoryEntry[]> {
    const view = await this.loops.get(scope, loopId);
    if (view === undefined || view.task.kind !== "event-loop") return [];
    const entries = await this.history.read(view.task.trigger.source);
    return entries.filter((entry) => entry.outcomes.some((item) => item.loopId === loopId));
  }

  private recordDiscard(sourceId: string, discard: WakeEmitDiscard): void {
    this.history.append(sourceId, [
      {
        at: discard.at,
        source: sourceId,
        key: discard.key,
        outcomes: [{ loopId: "", outcome: discard.outcome }],
      },
    ]);
  }

  /** Resolve one key's full detail from this session's loaded source. */
  async fetchWakeDetail(
    scope: TaskScope,
    sourceId: string,
    rawKey: string,
  ): Promise<WakeDetailResult> {
    const session = this.sessionFor(scope);
    const snapshot = await this.ensureSnapshot(session);
    const handle = snapshot.loaded.find((candidate) => candidate.id === sourceId);
    if (handle === undefined) {
      const available = snapshot.loaded.map((candidate) => candidate.id);
      const names = available.length > 0 ? available.join(", ") : "none";
      throw new LoopInputError(
        `Wake source "${sourceId}" is not loaded in this session; loaded sources: ${names}.`,
      );
    }
    const key = sanitizeWakeKey(rawKey);
    if (key === undefined) {
      throw new LoopInputError("Wake detail key must be a non-empty string.");
    }
    if (!handle.hasDetail()) {
      throw new LoopInputError(`Wake source "${sourceId}" does not support fetchDetail(key).`);
    }
    let value: unknown;
    try {
      value = await handle.fetchDetail(key);
    } catch (error) {
      throw new LoopInputError(
        `Wake source "${sourceId}" failed to fetch detail for key "${key}": ${errorMessage(error)}.`,
      );
    }
    if (value === undefined) {
      throw new LoopInputError(`Wake source "${sourceId}" has no detail for unknown key "${key}".`);
    }
    let serialized: string | undefined;
    try {
      serialized = serializeWakePayload(value);
    } catch (error) {
      throw new LoopInputError(
        `Wake source "${sourceId}" returned detail for key "${key}" that could not be serialized: ${errorMessage(error)}.`,
      );
    }
    if (serialized === undefined) {
      throw new LoopInputError(
        `Wake source "${sourceId}" returned detail for key "${key}" with no serializable text.`,
      );
    }
    const bounded = boundWakePayload(serialized, WAKE_DETAIL_MAX_CHARS);
    return { source: sourceId, key, payload: bounded.text, truncated: bounded.truncated };
  }

  /**
   * Hint when another live session listens to an exclusive source this session
   * declares (ADR-0062). Never throws and never blocks; missing source or read
   * failure answers undefined.
   */
  async wakeExclusiveNotice(scope: TaskScope, sourceId: string): Promise<string | undefined> {
    const session = this.sessionFor(scope);
    const snapshot = await this.ensureSnapshot(session);
    const handle = snapshot.loaded.find((candidate) => candidate.id === sourceId);
    if (handle === undefined) return undefined;
    const listeners = await readWakePresence(this.agentDir, { prune: true }).catch(() => []);
    return wakeExclusiveNotice(handle, listeners, scope.sessionId);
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
    const snapshot = await this.ensureSnapshot(session);
    const sourceId = task.trigger.source;
    const handle = snapshot.loaded.find((candidate) => candidate.id === sourceId);
    if (handle === undefined) {
      const available = snapshot.loaded.map((candidate) => candidate.id);
      const names = available.length > 0 ? available.join(", ") : "none";
      throw new LoopInputError(
        `Wake source "${sourceId}" is not loaded in this session; loaded sources: ${names}.`,
      );
    }
    const resolved = identityForTask(task, handle);
    if (!resolved.ok) {
      throw new LoopInputError(
        `Cannot listen to loop "${scope.id}" on wake source "${sourceId}" with effective params: ${resolved.reason}.`,
      );
    }
    const identity = resolved.identity;
    try {
      await this.subscribe(session, scope.id, identity);
    } catch (error) {
      if (error instanceof LoopInputError) throw error;
      throw new LoopInputError(
        `Could not listen to wake source instance ${identity.label}: ${errorMessage(error)}.`,
      );
    }
    let updated: LoopTaskView | undefined;
    try {
      updated = await this.loops.setListening({ ...scope }, true);
    } catch (error) {
      await this.removeSubscription(session, scope.id, identity.key).catch(() => undefined);
      throw error;
    }
    if (updated === undefined) {
      await this.removeSubscription(session, scope.id, identity.key).catch(() => undefined);
      return undefined;
    }
    await this.writePresence(session, identity);
    if (updated?.task.kind === "event-loop") {
      if (updated.task.lastFireAt !== undefined) {
        this.lastFireAt.set(loopKey(scope, scope.id), updated.task.lastFireAt);
      }
      if ((updated.task.pendingWakeCount ?? 0) > 0) {
        this.scheduleCatchUp(session, scope.id, identity.sourceId);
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
    const updated = await this.loops.setListening({ ...scope }, false);
    const found = this.findWatchForLoop(session, scope.id);
    if (found !== undefined) {
      const stopped = await this.removeSubscription(session, scope.id, found.key);
      if (stopped) {
        await removeWakePresence(
          this.agentDir,
          found.watch.identity.sourceId,
          session.scope.sessionId,
          found.watch.identity.canonicalParams,
        ).catch(() => undefined);
      }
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
    const found = this.findWatchForLoop(session, id);
    if (found === undefined) return;
    const stopped = await this.removeSubscription(session, id, found.key);
    if (stopped) {
      await removeWakePresence(
        this.agentDir,
        found.watch.identity.sourceId,
        session.scope.sessionId,
        found.watch.identity.canonicalParams,
      ).catch(() => undefined);
    }
  }

  /** A loop was deleted: release its subscription and presence without touching other loops. */
  async releaseLoop(id: string): Promise<void> {
    for (const session of this.sessions.values()) {
      for (const [instanceKey, watch] of [...session.watches]) {
        if (!watch.loopIds.has(id)) continue;
        const stopped = await this.removeSubscription(session, id, instanceKey);
        if (stopped) {
          await removeWakePresence(
            this.agentDir,
            watch.identity.sourceId,
            session.scope.sessionId,
            watch.identity.canonicalParams,
          ).catch(() => undefined);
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
      for (const watch of session.watches.values()) {
        for (const id of watch.loopIds) targets.push({ id, sourceId: watch.identity.sourceId });
      }
      for (const target of targets) {
        await this.tryCatchUp(session, target.id, target.sourceId);
      }
    }
  }

  /**
   * Rescan and load wake sources for one session without disrupting what is
   * running until the new set is validated. A thrown load keeps every old
   * handle; a changed source whose replacement failed keeps the old handle too.
   * Unchanged handles are reused, changed listening sources are stopped after
   * the new set loaded, their state is reloaded, and listening is restored.
   */
  async reload(scope: TaskScope): Promise<SourceReloadReport> {
    const session = this.sessionFor(scope);
    const previous = session.snapshot;
    const oldLoadedList = previous?.loaded ?? [];
    const oldLoadedById = new Map(oldLoadedList.map((source) => [source.id, source] as const));
    const unchangedIds = [...oldLoadedById.keys()];
    const keptLabelsOnAbort = (): string[] => {
      const watches = [...session.watches.values()];
      const watchedSources = new Set(watches.map((watch) => watch.identity.sourceId));
      return [
        ...unchangedIds.filter((id) => !watchedSources.has(id)),
        ...watches.map((watch) => watch.identity.label),
      ];
    };
    let snapshot: WakeSourcesSnapshot;
    try {
      snapshot = await this.loadSources({
        projectDir: this.projectDir ?? session.scope.cwd,
        agentDir: this.agentDir,
        sessionId: session.scope.sessionId,
        now: this.now,
        log: this.log,
        cacheBust: `${String(this.now())}-${String(++this.reloadSequence)}`,
        reuse: oldLoadedList,
      });
    } catch (error) {
      const message = errorMessage(error);
      this.log(`wake source reload failed: ${message}`);
      return {
        ok: false,
        error: message,
        added: [],
        changed: [],
        removed: [],
        unchanged: unchangedIds,
        kept: keptLabelsOnAbort(),
        conflicts: [],
        failures: [message],
        pending: (previous?.pending ?? []).map(describeSourceEntry),
        notices: [],
        dependencies: [],
        listening: [...session.watches.values()].map((watch) => watch.identity.label),
      };
    }

    const newLoadedById = new Map(snapshot.loaded.map((source) => [source.id, source] as const));
    const conflicts = snapshot.skipped
      .filter((entry) => entry.code === "duplicate-id")
      .map(describeSourceEntry);
    const failureEntries = snapshot.skipped.filter((entry) => entry.code !== "duplicate-id");
    const failures = failureEntries.map(describeSourceEntry);
    const pending = snapshot.pending.map(describeSourceEntry);
    const added: string[] = [];
    const changed: string[] = [];
    const removed: string[] = [];
    const unchanged: string[] = [];
    const kept: string[] = [];
    const keptSourceIds: string[] = [];
    const handleForId = new Map<string, LoadedWakeSource>();

    for (const fresh of snapshot.loaded) {
      const old = oldLoadedById.get(fresh.id);
      if (old === undefined) {
        added.push(fresh.id);
        handleForId.set(fresh.id, fresh);
        continue;
      }
      const same =
        old.layer === fresh.layer &&
        old.file === fresh.file &&
        old.hash === fresh.hash &&
        old.canonicalParams === fresh.canonicalParams;
      if (same) {
        unchanged.push(fresh.id);
        handleForId.set(fresh.id, old);
        if (fresh !== old) await fresh.discard();
        continue;
      }
      changed.push(fresh.id);
      handleForId.set(fresh.id, fresh);
      const oldEntries = [...session.watches.entries()].filter(
        ([, watch]) => watch.identity.sourceId === fresh.id,
      );
      const loopOwner = new Map<string, { key: string; watch: WatchEntry }>();
      for (const [key, watch] of oldEntries) {
        for (const loopId of watch.loopIds) loopOwner.set(loopId, { key, watch });
      }
      const groups = new Map<string, { identity: InstanceIdentity; loopIds: Set<string> }>();
      const stayOld = new Set<string>();
      for (const loopId of loopOwner.keys()) {
        const view = await this.loops.get(session.scope, loopId);
        const task = view?.task;
        const owner = loopOwner.get(loopId);
        if (task === undefined || task.kind !== "event-loop" || !task.listening) continue;
        const resolved = identityForTask(task, fresh);
        if (!resolved.ok) {
          const label = owner?.watch.identity.label ?? fresh.id;
          const message = `wake source instance ${label} reload failed: ${resolved.reason}`;
          this.log(message);
          failures.push(message);
          kept.push(label);
          stayOld.add(loopId);
          continue;
        }
        const existing = groups.get(resolved.identity.key);
        if (existing === undefined) {
          groups.set(resolved.identity.key, {
            identity: resolved.identity,
            loopIds: new Set([loopId]),
          });
        } else {
          existing.loopIds.add(loopId);
        }
      }
      const replacements: Array<{
        readonly identity: InstanceIdentity;
        readonly loopIds: Set<string>;
        readonly replacement: LoadedWakeSource;
      }> = [];
      for (const group of groups.values()) {
        let replacement: LoadedWakeSource;
        if (group.identity.canonicalParams === fresh.canonicalParams) {
          replacement = fresh;
        } else {
          try {
            replacement = await fresh.spawnInstance(group.identity.params ?? {});
          } catch (error) {
            const message = `wake source instance ${group.identity.label} reload failed: ${errorMessage(error)}`;
            this.log(message);
            failures.push(message);
            kept.push(group.identity.label);
            for (const loopId of group.loopIds) stayOld.add(loopId);
            continue;
          }
        }
        replacements.push({ ...group, replacement });
      }
      await Promise.all(
        oldEntries.map(([, watch]) => watch.source.flushState().catch(() => undefined)),
      );
      for (const group of replacements) {
        await group.replacement.reloadState().catch(() => undefined);
      }
      const retired = new Map<string, WatchEntry>();
      for (const [key, watch] of oldEntries) {
        const remaining = new Set<string>();
        for (const loopId of watch.loopIds) {
          if (stayOld.has(loopId)) remaining.add(loopId);
        }
        const replacementGroup = replacements.find((group) => group.identity.key === key);
        if (replacementGroup !== undefined) {
          for (const loopId of remaining) replacementGroup.loopIds.add(loopId);
          retired.set(key, watch);
          continue;
        }
        if (remaining.size === 0) {
          session.watches.delete(key);
          retired.set(key, watch);
        } else {
          watch.loopIds.clear();
          for (const loopId of remaining) watch.loopIds.add(loopId);
        }
      }
      for (const group of replacements) {
        const watch: WatchEntry = {
          identity: group.identity,
          source: group.replacement,
          loopIds: group.loopIds,
        };
        session.watches.set(group.identity.key, watch);
        group.replacement.start(
          (event) => this.enqueue(session, group.identity.key, group.identity.sourceId, event),
          (discard) => this.recordDiscard(group.identity.sourceId, discard),
        );
      }
      for (const [key, watch] of retired) {
        await watch.source.stop().catch(() => undefined);
        const stillPresent = session.watches.get(key);
        if (stillPresent === undefined || stillPresent.identity.key !== watch.identity.key) {
          await removeWakePresence(
            this.agentDir,
            watch.identity.sourceId,
            session.scope.sessionId,
            watch.identity.canonicalParams,
          ).catch(() => undefined);
        }
      }
      const oldStillWatched = [...session.watches.values()].some((watch) => watch.source === old);
      if (!oldStillWatched) await old.stop().catch(() => undefined);
    }

    for (const old of oldLoadedList) {
      if (newLoadedById.has(old.id)) continue;
      const failedNew = failureEntries.some(
        (entry) => (old.file !== undefined && entry.file === old.file) || entry.id === old.id,
      );
      if (failedNew) {
        const watched = [...session.watches.values()]
          .filter((watch) => watch.identity.sourceId === old.id)
          .map((watch) => watch.identity.label);
        for (const label of watched.length > 0 ? watched : [old.id]) kept.push(label);
        handleForId.set(old.id, old);
        keptSourceIds.push(old.id);
        continue;
      }
      removed.push(old.id);
      const watches = [...session.watches.values()].filter(
        (watch) => watch.identity.sourceId === old.id,
      );
      for (const watch of watches) {
        session.watches.delete(watch.identity.key);
        await watch.source.stop().catch(() => undefined);
        await removeWakePresence(
          this.agentDir,
          old.id,
          session.scope.sessionId,
          watch.identity.canonicalParams,
        ).catch(() => undefined);
      }
      await old.stop().catch(() => undefined);
    }

    const entries = snapshot.entries.map((entry) => {
      if (entry.status !== "loaded" || entry.id === undefined) return entry;
      const handle = handleForId.get(entry.id);
      if (handle === undefined || entry.handle === handle) return entry;
      return { ...entry, handle };
    });
    const loaded: LoadedWakeSource[] = [];
    for (const source of snapshot.loaded) {
      const handle = handleForId.get(source.id);
      if (handle !== undefined && !loaded.includes(handle)) loaded.push(handle);
    }
    for (const id of keptSourceIds) {
      const handle = handleForId.get(id);
      const entry = previous?.entries.find(
        (candidate) => candidate.status === "loaded" && candidate.id === id,
      );
      if (entry !== undefined) entries.push(entry);
      if (handle !== undefined && !loaded.includes(handle)) loaded.push(handle);
    }
    session.snapshot = {
      entries,
      loaded,
      pending: snapshot.pending,
      skipped: snapshot.skipped,
      notices: snapshot.notices,
      dependencies: snapshot.dependencies,
    };

    try {
      const views = await this.loops.list(scope);
      for (const view of views) {
        const task = view.task;
        if (task.kind !== "event-loop" || !task.listening) continue;
        const handle = session.snapshot.loaded.find((source) => source.id === task.trigger.source);
        if (handle === undefined) continue;
        const resolved = identityForTask(task, handle);
        if (!resolved.ok) {
          this.log(`could not restore event loop ${task.id}: ${resolved.reason}`);
          continue;
        }
        const identity = resolved.identity;
        try {
          const watch = session.watches.get(identity.key);
          if (watch !== undefined) {
            watch.loopIds.add(task.id);
            await this.writePresence(session, identity);
            if (task.lastFireAt !== undefined) {
              this.lastFireAt.set(loopKey(scope, task.id), task.lastFireAt);
            }
            if ((task.pendingWakeCount ?? 0) > 0) {
              this.scheduleCatchUp(session, task.id, identity.sourceId);
            }
            continue;
          }
          await this.subscribe(session, task.id, identity);
          await this.writePresence(session, identity);
          if (task.lastFireAt !== undefined) {
            this.lastFireAt.set(loopKey(scope, task.id), task.lastFireAt);
          }
          if ((task.pendingWakeCount ?? 0) > 0) {
            this.scheduleCatchUp(session, task.id, identity.sourceId);
          }
        } catch (error) {
          this.log(`could not restore event loop ${task.id}: ${errorMessage(error)}`);
        }
      }
    } catch (error) {
      this.log(`could not restore event loops after source reload: ${errorMessage(error)}`);
    }

    return {
      ok: true,
      added,
      changed,
      removed,
      unchanged,
      kept: [...new Set(kept)],
      conflicts,
      failures,
      pending,
      notices: [...snapshot.notices],
      dependencies: [...snapshot.dependencies],
      listening: [...session.watches.values()].map((watch) => watch.identity.label),
    };
  }

  /** Stop every watch, clear timers and delete this session's presence records. */
  async shutdown(): Promise<void> {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    this.inFlight.clear();
    this.lastFireAt.clear();
    for (const session of this.sessions.values()) {
      session.closed = true;
      for (const watch of session.watches.values()) {
        await watch.source.stop().catch(() => undefined);
        await removeWakePresence(
          this.agentDir,
          watch.identity.sourceId,
          session.scope.sessionId,
          watch.identity.canonicalParams,
        ).catch(() => undefined);
      }
      session.watches.clear();
      session.pendingPayloads.clear();
      session.snapshot = undefined;
    }
    this.sessions.clear();
  }

  private sessionFor(scope: TaskScope): SessionRuntime {
    const key = sessionKey(scope);
    let session = this.sessions.get(key);
    if (session === undefined) {
      session = { scope, watches: new Map(), pendingPayloads: new Map(), closed: false };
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
  private findWatchForLoop(
    session: SessionRuntime,
    loopId: string,
  ): { readonly key: string; readonly watch: WatchEntry } | undefined {
    for (const [key, watch] of session.watches) {
      if (watch.loopIds.has(loopId)) return { key, watch };
    }
    return undefined;
  }

  private async subscribe(
    session: SessionRuntime,
    loopId: string,
    identity: InstanceIdentity,
  ): Promise<void> {
    const existing = session.watches.get(identity.key);
    if (existing !== undefined) {
      existing.loopIds.add(loopId);
      return;
    }
    const snapshot = await this.ensureSnapshot(session);
    const handle = snapshot.loaded.find((candidate) => candidate.id === identity.sourceId);
    if (handle === undefined) {
      throw new LoopInputError(
        `Wake source "${identity.sourceId}" is not loaded in this session; check the source files before listening.`,
      );
    }
    let source: LoadedWakeSource;
    if (
      identity.canonicalParams === undefined ||
      identity.canonicalParams === handle.canonicalParams
    ) {
      source = handle;
    } else {
      source = await handle.spawnInstance(identity.params ?? {});
    }
    const watch: WatchEntry = { identity, source, loopIds: new Set([loopId]) };
    session.watches.set(identity.key, watch);
    source.start(
      (event) => this.enqueue(session, identity.key, identity.sourceId, event),
      (discard) => this.recordDiscard(identity.sourceId, discard),
    );
  }

  private async removeSubscription(
    session: SessionRuntime,
    loopId: string,
    instanceKey: string,
  ): Promise<boolean> {
    const key = loopKey(session.scope, loopId);
    session.pendingPayloads.delete(loopId);
    const timer = this.timers.get(key);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.timers.delete(key);
    }
    this.inFlight.delete(key);
    const watch = session.watches.get(instanceKey);
    if (watch === undefined) return false;
    watch.loopIds.delete(loopId);
    if (watch.loopIds.size > 0) return false;
    session.watches.delete(instanceKey);
    if (session.watches.size === 0) session.snapshot = undefined;
    await watch.source.stop().catch(() => undefined);
    return true;
  }

  private async writePresence(session: SessionRuntime, identity: InstanceIdentity): Promise<void> {
    await writeWakePresence(
      this.agentDir,
      {
        sessionId: session.scope.sessionId,
        pid: process.pid,
        sourceId: identity.sourceId,
        ...(identity.params === undefined ? {} : { params: identity.params }),
      },
      identity.canonicalParams,
    ).catch(() => undefined);
  }

  private enqueue(
    session: SessionRuntime,
    instanceKey: string,
    sourceId: string,
    event: WakeEvent,
  ): void {
    this.queue.push({ session, instanceKey, sourceId, event });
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
      readonly instanceKey: string;
      readonly sourceId: string;
      readonly event: WakeEvent;
    }>,
  ): Promise<void> {
    const entries: HistoryDraft[] = batch.map((item) => ({
      at: item.event.at,
      source: item.sourceId,
      key: item.event.key,
      outcomes: [],
    }));
    const addOutcome = (index: number, loopId: string, outcome: WakeHistoryOutcome): void => {
      entries[index]?.outcomes.push({ loopId, outcome });
    };
    const groups = new Map<
      string,
      {
        session: SessionRuntime;
        instanceKey: string;
        items: Array<{ readonly index: number; readonly event: WakeEvent }>;
      }
    >();
    for (const [index, item] of batch.entries()) {
      if (item.session.closed) {
        addOutcome(index, "", "dropped");
        continue;
      }
      const key = `${sessionKey(item.session.scope)}\u0000${item.instanceKey}`;
      const group = groups.get(key);
      if (group === undefined) {
        groups.set(key, {
          session: item.session,
          instanceKey: item.instanceKey,
          items: [{ index, event: item.event }],
        });
      } else {
        group.items.push({ index, event: item.event });
      }
    }
    try {
      for (const group of groups.values()) {
        const watch = group.session.watches.get(group.instanceKey);
        if (watch === undefined || watch.loopIds.size === 0) {
          for (const item of group.items) addOutcome(item.index, "", "dropped");
          continue;
        }
        for (const loopId of [...watch.loopIds]) {
          await this.handleEvent(
            group.session,
            loopId,
            watch.identity,
            group.items,
            (index, outcome) => addOutcome(index, loopId, outcome),
          );
        }
      }
    } finally {
      this.flushHistory(entries);
    }
  }

  private flushHistory(entries: readonly HistoryDraft[]): void {
    const bySource = new Map<string, WakeHistoryEntry[]>();
    for (const entry of entries) {
      if (entry.outcomes.length === 0) continue;
      const list = bySource.get(entry.source) ?? [];
      list.push({
        at: entry.at,
        source: entry.source,
        key: entry.key,
        outcomes: [...entry.outcomes],
      });
      bySource.set(entry.source, list);
    }
    for (const [sourceId, list] of bySource) this.history.append(sourceId, list);
  }

  private async handleEvent(
    session: SessionRuntime,
    loopId: string,
    identity: InstanceIdentity,
    items: ReadonlyArray<{ readonly index: number; readonly event: WakeEvent }>,
    reportOutcome: (index: number, outcome: WakeHistoryOutcome) => void,
  ): Promise<void> {
    const dropAll = (): void => {
      for (const item of items) reportOutcome(item.index, "dropped");
    };
    const view = await this.loops.get(session.scope, loopId);
    if (view === undefined) {
      dropAll();
      return;
    }
    const task = view.task;
    if (task.kind !== "event-loop") {
      dropAll();
      return;
    }
    const handle = session.snapshot?.loaded.find((source) => source.id === task.trigger.source);
    const effective = effectiveWakeParams(handle?.params, task.params);
    if (!effective.ok) {
      dropAll();
      return;
    }
    if (effective.canonicalParams !== identity.canonicalParams) {
      dropAll();
      return;
    }
    if (!task.listening || task.status !== "running") {
      dropAll();
      return;
    }

    const ring = WakeDedupeRing.fromJSON(task.dedupeWindow);
    const accepted: Array<{ readonly index: number; readonly event: WakeEvent }> = [];
    for (const item of items) {
      if (ring.accept(item.event.key)) accepted.push(item);
      else reportOutcome(item.index, "deduped");
    }
    if (accepted.length === 0) return;
    const window = ring.serialize();
    const at = this.now();
    const eventAt = accepted[accepted.length - 1]?.event.at ?? at;
    const keys = accepted.map((item) => item.event.key);
    const key = loopKey(session.scope, loopId);
    const last = this.lastFireAt.get(key);
    const gapOpen = last === undefined || at - last >= MIN_FIRE_GAP_MS;
    const pending = (task.pendingWakeCount ?? 0) > 0;
    if (pending || this.wakes.isBusy() || this.inFlight.has(key) || !gapOpen) {
      const merged = appendPendingWake(
        { keys: task.pendingWakeKeys ?? [], count: task.pendingWakeCount ?? 0 },
        keys,
      );
      for (const item of accepted) reportOutcome(item.index, "pending");
      const payloads = new Map(session.pendingPayloads.get(loopId) ?? []);
      for (const item of accepted) {
        const event = item.event;
        if (event.payload !== undefined) payloads.set(event.key, event);
      }
      const keptPayloads = new Map<string, WakeEvent>();
      for (const pendingKey of merged.keys) {
        const payloadEvent = payloads.get(pendingKey);
        if (payloadEvent !== undefined) keptPayloads.set(pendingKey, payloadEvent);
      }
      if (keptPayloads.size > 0) session.pendingPayloads.set(loopId, keptPayloads);
      else session.pendingPayloads.delete(loopId);
      await this.loops.recordEventSuspend({
        ...session.scope,
        id: loopId,
        window,
        lastEventAt: eventAt,
        pendingKeys: merged.keys,
        pendingCount: merged.count,
      });
      this.scheduleCatchUp(session, loopId, identity.sourceId);
      return;
    }
    try {
      await this.deliver(
        session,
        loopId,
        identity.sourceId,
        keys,
        keys.length,
        window,
        eventAt,
        accepted.map((item) => item.event),
      );
    } catch (error) {
      for (const item of accepted) reportOutcome(item.index, "dropped");
      throw error;
    }
    const outcome = keys.length <= 1 ? "woke" : "merged";
    for (const item of accepted) reportOutcome(item.index, outcome);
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
    const storedEvents = [...(session.pendingPayloads.get(loopId)?.values() ?? [])];
    const keys = task.pendingWakeKeys ?? [];
    await this.deliver(
      session,
      loopId,
      sourceId,
      keys,
      total,
      task.dedupeWindow ?? [],
      task.lastEventAt ?? now,
      storedEvents,
    );
    this.history.markPending(sourceId, loopId, keys, total <= 1 ? "woke" : "merged");
  }

  private async deliver(
    session: SessionRuntime,
    loopId: string,
    sourceId: string,
    keys: readonly string[],
    total: number,
    window: readonly string[],
    lastEventAt: number,
    events: readonly WakeEvent[] = [],
  ): Promise<void> {
    const key = loopKey(session.scope, loopId);
    session.pendingPayloads.delete(loopId);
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
        events,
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
