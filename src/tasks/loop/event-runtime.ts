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

import { readSessionBusCursors, writeSessionBusCursors } from "../../sources/bus/session-cursor.js";
import {
  autostartPathExists,
  autostartStatus,
  type BuiltinWakeSource,
  boundWakePayload,
  canonicalizeBusInstance,
  effectiveWakeParams,
  evaluateAutostartCondition,
  evaluateAutostartWhen,
  type LoadedWakeSource,
  loadWakeSources,
  readWakePresence,
  removeWakePresence,
  sanitizeWakeKey,
  serializeWakePayload,
  WAKE_DETAIL_MAX_CHARS,
  type WakeAutostartRuntime,
  type WakeAutostartStatus,
  WakeBusClient,
  WakeBusClientError,
  type WakeBusCursor,
  type WakeBusInstanceRef,
  type WakeBusStatusSnapshot,
  type WakeBusSubscriptionHandle,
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

interface BusWatch {
  readonly handle: WakeBusSubscriptionHandle;
  readonly instanceKey: string;
  readonly location: WakeBusInstanceRef;
}

interface BusEventMeta {
  readonly client: WakeBusClient;
  readonly instanceKey: string;
  readonly epoch: string;
  readonly seq: number;
}

interface WatchEntry {
  readonly identity: InstanceIdentity;
  readonly source: LoadedWakeSource;
  readonly loopIds: Set<string>;
  bus?: BusWatch;
  localStarted?: boolean;
  localReason?: string;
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
  /** Per-declaration evaluation result keyed by the sidecar's absolute path (ADR-0070). */
  readonly autostart: Map<string, WakeAutostartRuntime>;
  readonly pendingPayloads: Map<string, Map<string, WakeEvent>>;
  bus?: WakeBusClient;
  busCursors?: Map<string, WakeBusCursor>;
  busStart?: Promise<void>;
  cursorWrite?: Promise<void>;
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
  /** Package-shipped sources passed to every loader call (ADR-0072). */
  readonly builtins?: readonly BuiltinWakeSource[];
  /** ADR-0064: share file-backed watch sources through the machine bus. */
  readonly wakeBusEnabled?: boolean;
  /** ADR-0064: a source's ctx.notify shown once to this session. */
  readonly notify?: (message: string) => void;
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
  /** Fixed source-level params (ADR-0065) when a `<stem>.params.json` exists. */
  readonly params?: Record<string, unknown>;
  readonly status: WakeSourceEntryStatus;
  readonly describe?: string;
  readonly exclusive?: boolean;
  readonly code?: string;
  readonly reason?: string;
  /** Declared autostart status for this source (ADR-0070); absent when it has no declaration. */
  readonly autostart?: WakeAutostartStatus;
}

/** How this session watches one source instance right now (ADR-0067). */
export interface WakeWatchListing {
  readonly sourceId: string;
  readonly canonicalParams?: string;
  readonly params?: Record<string, unknown>;
  readonly mode: "bus" | "local";
  /** Why the instance runs a local watch while the wake bus is on. */
  readonly reason?: string;
}
export interface WakeSourcesState {
  readonly sources: readonly WakeSourceListing[];
  readonly listeners: readonly WakePresenceRecord[];
  readonly dependencies: readonly WorkspaceDependenciesResult[];
  /** ADR-0064 live bus status rows; absent when the bus is off. */
  readonly busStatuses?: readonly WakeBusStatusSnapshot[];
  /** This session's live watches and how each is backed; absent when none (ADR-0067). */
  readonly watches?: readonly WakeWatchListing[];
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
  private readonly notify: (message: string) => void;
  private readonly loadSources: typeof loadWakeSources;
  private readonly builtins: readonly BuiltinWakeSource[];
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
    readonly bus?: BusEventMeta;
  }> = [];
  private queued = false;
  private reloadSequence = 0;
  private readonly wakeBusEnabled: boolean;

  constructor(options: EventRuntimeOptions) {
    this.loops = options.loops;
    this.wakes = options.wakes;
    this.agentDir = options.agentDir;
    this.projectDir = options.projectDir;
    this.now = options.now ?? Date.now;
    this.log = options.log ?? (() => undefined);
    this.notify = options.notify ?? this.log;
    this.loadSources = options.loadSources ?? loadWakeSources;
    this.builtins = options.builtins ?? [];
    this.history = new WakeHistoryStore(options.agentDir, { log: this.log });
    this.wakeBusEnabled = options.wakeBusEnabled === true;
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
    await this.runAutostart(scope, session);
    await readWakePresence(this.agentDir, { prune: true }).catch(() => []);
  }

  /**
   * Evaluate every loaded source's autostart declaration and make the session
   * match it (ADR-0070): a met condition creates and arms the loop it names, or
   * arms an existing running loop that is not listening; an unmet condition
   * unlistens a listening loop but keeps its record. Nothing here throws out of
   * `attach`/`reload`: a failure is logged and surfaced as an `autostart.problem`.
   */
  private async runAutostart(scope: TaskScope, session: SessionRuntime): Promise<void> {
    const snapshot = session.snapshot;
    if (snapshot === undefined) return;
    let views = await this.loops.list(scope);
    for (const entry of snapshot.entries) {
      if (entry.status !== "loaded" || entry.id === undefined) continue;
      const auto = entry.autostart;
      const declaration = auto?.declaration;
      if (auto === undefined || declaration === undefined) continue;
      const file = auto.file;
      const sourceId = entry.id;
      const matched = views.find(
        (view) => view.task.kind === "event-loop" && view.task.autoStartFile === file,
      );
      let met = false;
      let problem: string | undefined;
      try {
        met = await evaluateAutostartCondition(declaration.when, {
          env: process.env,
          dir: scope.cwd,
          exists: autostartPathExists,
        });
      } catch (error) {
        const message = `could not autostart event loop for ${file}: ${errorMessage(error)}`;
        this.log(message);
        session.autostart.set(file, { met: false, problem: message });
        continue;
      }
      const handle = entry.handle;
      if (met && handle?.hasAutostartWhen() === true) {
        const evaluated = await evaluateAutostartWhen(() =>
          handle.callAutostartWhen({ cwd: scope.cwd }),
        );
        if (evaluated.ok) {
          met = evaluated.met;
        } else {
          met = false;
          problem = `could not evaluate autostart condition for ${sourceId}: ${evaluated.reason}`;
          this.log(problem);
        }
      }
      if (met) {
        if (matched === undefined) {
          let created: LoopTaskView | undefined;
          try {
            created = await this.loops.createEvent({
              ...scope,
              source: sourceId,
              prompt: declaration.loop.prompt,
              ...(declaration.loop.name === undefined ? {} : { name: declaration.loop.name }),
              ...(declaration.loop.params === undefined ? {} : { params: declaration.loop.params }),
              ...(declaration.loop.guard === undefined ? {} : { guard: declaration.loop.guard }),
              ...(declaration.loop.maxFires === undefined
                ? {}
                : { maxFires: declaration.loop.maxFires }),
              ...(declaration.loop.expiresIn === undefined
                ? {}
                : { expiresIn: declaration.loop.expiresIn }),
              autoStartFile: file,
            });
            views = [...views, created];
            await this.listen({ ...scope, id: created.task.id });
            session.autostart.set(file, { met: true, loopId: created.task.id });
          } catch (error) {
            const message = `could not autostart event loop for ${file}: ${errorMessage(error)}`;
            this.log(message);
            session.autostart.set(file, {
              met: true,
              ...(created === undefined ? {} : { loopId: created.task.id }),
              problem: message,
            });
          }
        } else if (
          matched.task.kind === "event-loop" &&
          matched.task.status === "running" &&
          !matched.task.listening
        ) {
          try {
            await this.listen({ ...scope, id: matched.task.id });
            session.autostart.set(file, { met: true, loopId: matched.task.id });
          } catch (error) {
            const message = `could not autostart event loop ${matched.task.id} for ${file}: ${errorMessage(error)}`;
            this.log(message);
            session.autostart.set(file, { met: true, loopId: matched.task.id, problem: message });
          }
        } else {
          session.autostart.set(file, { met: true, loopId: matched.task.id });
        }
      } else {
        let failure: string | undefined;
        if (matched !== undefined && matched.task.kind === "event-loop" && matched.task.listening) {
          try {
            await this.unlisten({ ...scope, id: matched.task.id });
          } catch (error) {
            failure = `could not autostart event loop ${matched.task.id} for ${file}: ${errorMessage(error)}`;
            this.log(failure);
          }
        }
        const unmetProblem =
          problem !== undefined && failure !== undefined
            ? `${problem}; ${failure}`
            : (problem ?? failure);
        session.autostart.set(file, {
          met: false,
          ...(matched === undefined ? {} : { loopId: matched.task.id }),
          ...(unmetProblem === undefined ? {} : { problem: unmetProblem }),
        });
      }
    }
  }

  private busLog(message: string): void {
    this.log(`wake bus: ${message}`);
  }

  private async ensureBus(session: SessionRuntime): Promise<WakeBusClient | undefined> {
    if (!this.wakeBusEnabled) return undefined;
    if (session.bus === undefined) {
      const client = new WakeBusClient({
        agentDir: this.agentDir,
        sessionId: session.scope.sessionId,
        projectDir: this.projectDir ?? session.scope.cwd,
        now: this.now,
        log: (message) => this.busLog(message),
        callbacks: {
          onConnected: (reconnected) => {
            if (reconnected) this.busLog("reconnected; subscriptions restored");
          },
          onDisconnected: (message) => {
            this.busLog(`disconnected${message === undefined ? "" : `: ${message}`}`);
          },
          onFallback: () => {
            void this.handleBusFallback(session).catch((error) => {
              this.busLog(`fallback failed: ${errorMessage(error)}`);
            });
          },
        },
      });
      session.bus = client;
    }
    const client = session.bus;
    if (client.connected) return client;
    if (session.busStart === undefined) {
      session.busStart = client
        .start()
        .then((mode) => {
          if (mode !== "connected") this.busLog(`unavailable (${mode})`);
        })
        .catch((error) => {
          this.busLog(`start failed: ${errorMessage(error)}`);
        })
        .finally(() => {
          session.busStart = undefined;
        });
    }
    await session.busStart;
    return client.connected ? client : undefined;
  }

  private async ensureBusCursors(session: SessionRuntime): Promise<Map<string, WakeBusCursor>> {
    if (session.busCursors === undefined) {
      session.busCursors = await readSessionBusCursors(session.scope.cwd, session.scope.sessionId);
    }
    return session.busCursors;
  }

  private async persistBusCursors(session: SessionRuntime): Promise<void> {
    const cursors = session.busCursors;
    if (cursors === undefined) return;
    const snapshot = new Map(cursors);
    const write = (session.cursorWrite ?? Promise.resolve())
      .then(() => writeSessionBusCursors(session.scope.cwd, session.scope.sessionId, snapshot))
      .catch((error) => {
        this.busLog(`could not save session cursors: ${errorMessage(error)}`);
      });
    session.cursorWrite = write;
    await write;
  }

  private busLocationFor(
    session: SessionRuntime,
    identity: InstanceIdentity,
    source: LoadedWakeSource,
  ): WakeBusInstanceRef | undefined {
    if (source.file === undefined) return undefined;
    if (source.layer !== "user" && source.layer !== "project") return undefined;
    const layer: "user" | "project" = source.layer;
    const location: WakeBusInstanceRef = {
      layer,
      file: source.file,
      sourceId: identity.sourceId,
      ...(layer === "project" ? { projectRoot: this.projectDir ?? session.scope.cwd } : {}),
      ...(identity.canonicalParams !== undefined ? { params: identity.params ?? {} } : {}),
    };
    return location;
  }

  private async startBusWatch(session: SessionRuntime, watch: WatchEntry): Promise<void> {
    const client = await this.ensureBus(session);
    if (client === undefined) {
      throw new WakeBusClientError("disconnected", "the wake bus is unavailable");
    }
    const location = this.busLocationFor(session, watch.identity, watch.source);
    if (location === undefined) {
      throw new WakeBusClientError(
        "invalid-request",
        "wake source has no file path that the wake bus can watch",
      );
    }
    const cursors = await this.ensureBusCursors(session);
    const canonical = canonicalizeBusInstance(location);
    const lookupKey = canonical.ok ? canonical.instance.instanceKey : watch.identity.key;
    const cursor = cursors.get(lookupKey);
    const handle = await client.subscribe(location, {
      ...(cursor === undefined ? {} : { cursor }),
      handlers: {
        onEvent: (event) => {
          if (session.watches.get(watch.identity.key) !== watch) return;
          this.enqueue(session, watch.identity.key, event.sourceId, event.event, {
            client,
            instanceKey: event.instanceKey,
            epoch: event.epoch,
            seq: event.seq,
          });
        },
        onBaseline: (result) => {
          if (!result.baseline) return;
          if (cursor !== undefined && cursor.epoch !== result.epoch) {
            this.busLog(
              `session cursor for ${watch.identity.label} moved from epoch ${cursor.epoch.slice(0, 12)} to ${result.epoch.slice(0, 12)}; starting at head seq ${String(result.headSeq)}`,
            );
          }
          if (session.busCursors === undefined) session.busCursors = new Map();
          session.busCursors.set(result.instanceKey, {
            epoch: result.epoch,
            seq: result.headSeq,
          });
          void this.persistBusCursors(session);
        },
        onStatus: (status) => {
          const message = status.message === undefined ? "" : `: ${status.message}`;
          this.busLog(`subscription status ${status.kind} for ${watch.identity.label}${message}`);
          if (status.kind === "notify" && status.message !== undefined) {
            this.notify(status.message);
          }
        },
      },
    });
    if (session.watches.get(watch.identity.key) !== watch) {
      await handle.unsubscribe().catch(() => undefined);
      return;
    }
    watch.bus = { handle, instanceKey: handle.instanceKey, location };
  }

  private startLocalWatch(session: SessionRuntime, watch: WatchEntry): void {
    if (watch.bus !== undefined || watch.localStarted === true) return;
    watch.localStarted = true;
    try {
      watch.source.start(
        (event) => this.enqueue(session, watch.identity.key, watch.identity.sourceId, event),
        (discard) => this.recordDiscard(watch.identity.sourceId, discard),
      );
    } catch (error) {
      watch.localStarted = false;
      throw error;
    }
  }

  private async stopWatch(watch: WatchEntry): Promise<void> {
    const bus = watch.bus;
    watch.bus = undefined;
    if (bus !== undefined) {
      await bus.handle.unsubscribe().catch(() => undefined);
    }
    if (watch.localStarted === true) {
      watch.localStarted = false;
      await watch.source.stop().catch(() => undefined);
    }
  }

  private async handleBusFallback(session: SessionRuntime): Promise<void> {
    if (!this.wakeBusEnabled) return;
    let degraded = false;
    for (const watch of [...session.watches.values()]) {
      if (watch.bus === undefined) continue;
      if (watch.source.exclusive === true) continue;
      const bus = watch.bus;
      watch.bus = undefined;
      watch.localReason = "the wake bus disconnected";
      await bus.handle.unsubscribe().catch(() => undefined);
      try {
        this.startLocalWatch(session, watch);
        degraded = true;
      } catch (error) {
        this.busLog(`local fallback failed for ${watch.identity.label}: ${errorMessage(error)}`);
      }
    }
    if (degraded) {
      this.busLog("shared wake sources fell back to session-local watches");
    }
  }

  /** The panel's view of source discovery and live listeners, without handles. */
  async wakeSources(scope: TaskScope): Promise<WakeSourcesState> {
    const session = this.sessionFor(scope);
    const snapshot = await this.ensureSnapshot(session);
    const listeners = await readWakePresence(this.agentDir, { prune: true }).catch(() => []);
    let busStatuses: readonly WakeBusStatusSnapshot[] | undefined;
    if (this.wakeBusEnabled) {
      const client =
        session.bus?.connected === true
          ? session.bus
          : session.watches.size > 0
            ? await this.ensureBus(session)
            : undefined;
      if (client?.connected === true) {
        try {
          busStatuses = await client.status();
        } catch (error) {
          this.busLog(`status failed: ${errorMessage(error)}`);
        }
      }
    }
    const watches: WakeWatchListing[] = [...session.watches.values()].map((watch) => ({
      sourceId: watch.identity.sourceId,
      ...(watch.identity.canonicalParams === undefined
        ? {}
        : { canonicalParams: watch.identity.canonicalParams }),
      ...(watch.identity.params === undefined ? {} : { params: watch.identity.params }),
      mode: watch.bus !== undefined ? "bus" : "local",
      ...(watch.localReason === undefined ? {} : { reason: watch.localReason }),
    }));
    return {
      sources: snapshot.entries.map((entry) => ({
        ...(entry.id !== undefined ? { id: entry.id } : {}),
        layer: entry.layer,
        ...(entry.file !== undefined ? { file: entry.file } : {}),
        ...(entry.handle?.params === undefined ? {} : { params: entry.handle.params }),
        status: entry.status,
        ...(entry.describe !== undefined ? { describe: entry.describe } : {}),
        ...(entry.exclusive === true ? { exclusive: true } : {}),
        ...(entry.code !== undefined ? { code: entry.code } : {}),
        ...(entry.reason !== undefined ? { reason: entry.reason } : {}),
        ...(entry.autostart === undefined
          ? {}
          : {
              autostart: autostartStatus(
                entry.autostart,
                session.autostart.get(entry.autostart.file),
              ),
            }),
      })),
      listeners: listeners.map((record) => ({ ...record })),
      dependencies: snapshot.dependencies ?? [],
      ...(busStatuses === undefined ? {} : { busStatuses }),
      ...(watches.length === 0 ? {} : { watches }),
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

  /** Resolve one key's full detail from the source instance used by this session or a loop. */
  async fetchWakeDetail(
    scope: TaskScope,
    sourceId: string,
    rawKey: string,
    loopId?: string,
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
    let source = handle;
    let identity: InstanceIdentity | undefined;
    let temporary = false;
    if (loopId !== undefined) {
      const view = await this.loops.get(scope, loopId);
      if (view === undefined || view.task.kind !== "event-loop") {
        throw new LoopInputError(`Event loop "${loopId}" was not found.`);
      }
      if (view.task.trigger.source !== sourceId) {
        throw new LoopInputError(
          `Event loop "${loopId}" listens to wake source "${view.task.trigger.source}", not "${sourceId}".`,
        );
      }
      const resolved = identityForTask(view.task, handle);
      if (!resolved.ok) {
        throw new LoopInputError(
          `Cannot fetch wake detail for loop "${loopId}": ${resolved.reason}.`,
        );
      }
      identity = resolved.identity;
      const watch = this.findWatchForLoop(session, loopId)?.watch;
      if (watch !== undefined && watch.identity.key === identity.key) {
        source = watch.source;
      } else if (
        identity.canonicalParams !== undefined &&
        identity.canonicalParams !== handle.canonicalParams
      ) {
        try {
          source = await handle.spawnInstance(identity.params ?? {});
          temporary = true;
        } catch (error) {
          throw new LoopInputError(
            `Wake source "${sourceId}" could not build the instance for loop "${loopId}": ${errorMessage(error)}.`,
          );
        }
      }
    } else {
      const watches = [...session.watches.values()].filter(
        (watch) => watch.identity.sourceId === sourceId,
      );
      if (watches.length > 1) {
        const labels = [...new Set(watches.map((watch) => watch.identity.label))].sort().join(", ");
        throw new LoopInputError(
          `Wake source "${sourceId}" has multiple active instances (${labels}); pass loopId to choose one.`,
        );
      }
      if (watches.length === 1) {
        const watch = watches[0];
        if (watch !== undefined) {
          source = watch.source;
          identity = watch.identity;
        }
      }
    }
    try {
      if (!source.hasDetail()) {
        throw new LoopInputError(`Wake source "${sourceId}" does not support fetchDetail(key).`);
      }
      if (
        this.wakeBusEnabled &&
        source.file !== undefined &&
        (source.layer === "user" || source.layer === "project")
      ) {
        const client = await this.ensureBus(session);
        if (client?.connected === true) {
          try {
            const fallbackLocation: WakeBusInstanceRef = {
              layer: source.layer,
              file: source.file,
              sourceId,
              ...(source.layer === "project"
                ? { projectRoot: this.projectDir ?? session.scope.cwd }
                : {}),
            };
            const detail = await client.fetchDetail(
              sourceId,
              key,
              identity === undefined
                ? fallbackLocation
                : (this.busLocationFor(session, identity, source) ?? fallbackLocation),
            );
            return {
              source: sourceId,
              key,
              payload: detail.text,
              truncated: detail.truncated,
            };
          } catch (error) {
            if (!(error instanceof WakeBusClientError && error.code === "disconnected")) {
              throw new LoopInputError(
                `Wake source "${sourceId}" failed to fetch detail for key "${key}": ${errorMessage(error)}.`,
              );
            }
          }
        }
      }
      let value: unknown;
      try {
        value = await source.fetchDetail(key);
      } catch (error) {
        throw new LoopInputError(
          `Wake source "${sourceId}" failed to fetch detail for key "${key}": ${errorMessage(error)}.`,
        );
      }
      if (value === undefined) {
        throw new LoopInputError(
          `Wake source "${sourceId}" has no detail for unknown key "${key}".`,
        );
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
    } finally {
      if (temporary) await source.discard().catch(() => undefined);
    }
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

  /**
   * Release every watched loop that ended without an event of its own (an
   * expired event loop swept by the pump): drop its subscription and presence
   * so a source stops once its last listener leaves.
   */
  async releaseEndedLoops(): Promise<void> {
    for (const session of [...this.sessions.values()]) {
      if (session.closed) continue;
      const ids = new Set<string>();
      for (const watch of session.watches.values()) {
        for (const id of watch.loopIds) ids.add(id);
      }
      for (const id of ids) await this.releaseEndedLoop(session.scope, id);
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
        builtins: this.builtins,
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
    const freshIdsToDrop = new Set<string>();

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
      handleForId.set(fresh.id, fresh);
      const oldEntries = [...session.watches.entries()].filter(
        ([, watch]) => watch.identity.sourceId === fresh.id,
      );
      const busEntries = oldEntries.filter(([, watch]) => watch.bus !== undefined);
      if (busEntries.length > 0) {
        const client = await this.ensureBus(session);
        let reloadError: string | undefined;
        if (client?.connected !== true) {
          reloadError = "the wake bus is unavailable";
        } else {
          for (const [, watch] of busEntries) {
            if (watch.bus === undefined) continue;
            try {
              await client.reload(watch.bus.location);
            } catch (error) {
              reloadError = errorMessage(error);
              break;
            }
          }
        }
        if (reloadError !== undefined) {
          const label = oldEntries[0]?.[1].identity.label ?? fresh.id;
          const message = `wake source instance ${label} reload failed: ${reloadError}`;
          this.log(message);
          failures.push(message);
          for (const [, watch] of oldEntries) kept.push(watch.identity.label);
          freshIdsToDrop.add(fresh.id);
          keptSourceIds.push(fresh.id);
          handleForId.set(fresh.id, old);
          if (fresh !== old) await fresh.discard();
          continue;
        }
      }
      changed.push(fresh.id);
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
      const hadBus = oldEntries.some(([, watch]) => watch.bus !== undefined);
      await Promise.all(
        oldEntries
          .filter(([, watch]) => watch.bus === undefined)
          .map(([, watch]) => watch.source.flushState().catch(() => undefined)),
      );
      if (!hadBus) {
        for (const group of replacements) {
          await group.replacement.reloadState().catch(() => undefined);
        }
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
        if (hadBus) {
          const client = await this.ensureBus(session);
          if (client !== undefined) {
            try {
              await this.startBusWatch(session, watch);
              continue;
            } catch (error) {
              if (group.replacement.exclusive === true) {
                this.log(
                  `wake bus reload subscribe failed for ${group.identity.label}: ${errorMessage(error)}`,
                );
                session.watches.delete(group.identity.key);
                continue;
              }
              watch.localReason = errorMessage(error);
              this.log(
                `wake bus subscribe failed for ${group.identity.label}: ${errorMessage(error)}; falling back to a local watch`,
              );
            }
          } else if (group.replacement.exclusive === true) {
            this.log(
              `wake bus reload subscribe failed for ${group.identity.label}: the wake bus is unavailable`,
            );
            session.watches.delete(group.identity.key);
            continue;
          }
        }
        if (hadBus && watch.localReason === undefined) {
          watch.localReason = "the wake bus is unavailable";
        }
        this.startLocalWatch(session, watch);
      }
      for (const [key, watch] of retired) {
        await this.stopWatch(watch);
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
        await this.stopWatch(watch);
        await removeWakePresence(
          this.agentDir,
          old.id,
          session.scope.sessionId,
          watch.identity.canonicalParams,
        ).catch(() => undefined);
      }
      await old.stop().catch(() => undefined);
    }

    const entries = snapshot.entries.flatMap((entry) => {
      if (entry.status === "loaded" && entry.id !== undefined && freshIdsToDrop.has(entry.id))
        return [];
      if (entry.status !== "loaded" || entry.id === undefined) return [entry];
      const handle = handleForId.get(entry.id);
      if (handle === undefined || entry.handle === handle) return [entry];
      return [{ ...entry, handle }];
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
    await this.runAutostart(scope, session);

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
        await this.stopWatch(watch);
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
      const client = session.bus;
      session.bus = undefined;
      if (client !== undefined) await client.stop().catch(() => undefined);
      await session.cursorWrite?.catch(() => undefined);
    }
    this.sessions.clear();
    this.sessions.clear();
  }

  private sessionFor(scope: TaskScope): SessionRuntime {
    const key = sessionKey(scope);
    let session = this.sessions.get(key);
    if (session === undefined) {
      session = {
        scope,
        watches: new Map(),
        pendingPayloads: new Map(),
        closed: false,
        autostart: new Map(),
      };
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
      builtins: this.builtins,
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
    const location = this.wakeBusEnabled
      ? this.busLocationFor(session, identity, source)
      : undefined;
    if (location !== undefined) {
      const client = await this.ensureBus(session);
      if (client !== undefined) {
        try {
          await this.startBusWatch(session, watch);
          return;
        } catch (error) {
          if (
            source.exclusive === true ||
            (error instanceof WakeBusClientError && error.code === "exclusive-claimed")
          ) {
            session.watches.delete(identity.key);
            throw this.busListenError(identity, source, error);
          }
          watch.localReason = errorMessage(error);
          this.log(
            `wake bus subscribe failed for ${identity.label}: ${errorMessage(error)}; falling back to a local watch`,
          );
        }
      } else if (source.exclusive === true) {
        session.watches.delete(identity.key);
        throw this.busListenError(
          identity,
          source,
          new WakeBusClientError("disconnected", "the wake bus is unavailable"),
        );
      }
    }
    if (location !== undefined && watch.localReason === undefined) {
      watch.localReason = "the wake bus is unavailable";
    }
    if (watch.bus === undefined) {
      try {
        this.startLocalWatch(session, watch);
      } catch (error) {
        session.watches.delete(identity.key);
        throw error;
      }
    }
  }

  private busListenError(
    identity: InstanceIdentity,
    source: LoadedWakeSource,
    error: unknown,
  ): LoopInputError {
    if (error instanceof WakeBusClientError && error.code === "exclusive-claimed") {
      const holder = error.holder;
      const sessionId =
        typeof holder === "object" && holder !== null && "sessionId" in holder
          ? (holder as { readonly sessionId?: unknown }).sessionId
          : undefined;
      const who =
        typeof sessionId === "string" && sessionId.length > 0
          ? `session @${sessionId.slice(0, 6)}`
          : "another session";
      return new LoopInputError(
        `Exclusive wake source instance ${identity.label} is already claimed by ${who}; wait for that session to stop listening, then listen again.`,
      );
    }
    const kind =
      source.exclusive === true ? "exclusive wake source instance" : "wake source instance";
    return new LoopInputError(
      `Could not listen to ${kind} ${identity.label}: ${errorMessage(error)}.`,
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
    await this.stopWatch(watch);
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
    bus?: BusEventMeta,
  ): void {
    this.queue.push({
      session,
      instanceKey,
      sourceId,
      event,
      ...(bus === undefined ? {} : { bus }),
    });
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
      readonly bus?: BusEventMeta;
    }>,
  ): Promise<void> {
    const entries: HistoryDraft[] = batch.map((item) => ({
      at: item.event.at,
      source: item.sourceId,
      key: item.event.key,
      outcomes: [],
    }));
    const busReports: Promise<void>[] = [];
    const addOutcome = (index: number, loopId: string, outcome: WakeHistoryOutcome): void => {
      const item = batch[index];
      if (item?.bus !== undefined) {
        busReports.push(
          item.bus.client
            .reportOutcome({
              sourceId: item.sourceId,
              key: item.event.key,
              at: item.event.at,
              loopId,
              outcome,
            })
            .catch((error) => {
              this.busLog(
                `could not report outcome for ${item.sourceId}/${item.event.key}: ${errorMessage(error)}`,
              );
            }),
        );
        return;
      }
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
      await Promise.allSettled(busReports);
      this.flushHistory(entries);
      await this.advanceBusCursors(batch);
    }
  }
  private async advanceBusCursors(
    batch: ReadonlyArray<{
      readonly session: SessionRuntime;
      readonly bus?: BusEventMeta;
    }>,
  ): Promise<void> {
    const advances = new Map<SessionRuntime, Map<string, WakeBusCursor>>();
    for (const item of batch) {
      if (item.bus === undefined || item.session.closed) continue;
      let updates = advances.get(item.session);
      if (updates === undefined) {
        updates = new Map();
        advances.set(item.session, updates);
      }
      const current =
        updates.get(item.bus.instanceKey) ?? item.session.busCursors?.get(item.bus.instanceKey);
      let next: WakeBusCursor;
      if (current === undefined) {
        next = { epoch: item.bus.epoch, seq: item.bus.seq };
      } else if (current.epoch === item.bus.epoch) {
        next = { epoch: current.epoch, seq: Math.max(current.seq, item.bus.seq) };
      } else {
        next = { epoch: item.bus.epoch, seq: item.bus.seq };
      }
      updates.set(item.bus.instanceKey, next);
    }
    for (const [session, updates] of advances) {
      if (session.busCursors === undefined) session.busCursors = new Map();
      for (const [key, cursor] of updates) session.busCursors.set(key, cursor);
      await this.persistBusCursors(session);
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
    const watch = this.findWatchForLoop(session, loopId)?.watch;
    const outcome = total <= 1 ? "woke" : "merged";
    if (watch?.bus !== undefined && session.bus !== undefined) {
      for (const pendingKey of keys) {
        await session.bus
          .reportOutcome({
            sourceId,
            key: pendingKey,
            at: this.now(),
            loopId,
            outcome,
          })
          .catch((error) => {
            this.busLog(
              `could not report catch-up outcome for ${sourceId}/${pendingKey}: ${errorMessage(error)}`,
            );
          });
      }
    } else {
      this.history.markPending(sourceId, loopId, keys, outcome);
    }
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
