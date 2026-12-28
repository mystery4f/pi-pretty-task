/**
 * Machine-wide wake source bus daemon (ADR-0064): one process per agentDir
 * owns each shared source watch, keeps a short in-memory replay ring, serves
 * per-session subscriptions and writes the single shared event history.
 *
 * The daemon is an internal process launched by `WakeBusClient`; it speaks
 * newline-delimited JSON over a Unix socket or named pipe and exits after an
 * idle period with no connections.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { appendFile, open, readFile, realpath, unlink } from "node:fs/promises";
import { createServer, type Server, type Socket } from "node:net";
import { dirname, join, resolve } from "node:path";
import { checkWakeSourceFile, readWakeSourceText } from "../check.js";
import { WakeSourceContextController } from "../context.js";
import {
  boundWakePayload,
  checkSourceShape,
  serializeWakePayload,
  WAKE_DETAIL_MAX_CHARS,
  type WakeEvent,
  type WakeSource,
} from "../contract.js";
import { LoadedWakeSource, type WakeEmitDiscard } from "../handle.js";
import { WakeHistoryStore } from "../history.js";
import { projectWakeSourcesDirectory, userWakeSourcesDirectory } from "../loader.js";
import { SourceStateStore } from "../state.js";
import { readSourceTrust, sourceTrustPath } from "../trust.js";
import {
  busSourceStatePath,
  ensureBusRuntimeDirectories,
  isProcessAlive,
  newBusNonce,
  readBusMetadata,
  removeBusMetadataIfNonce,
  resolveBusEndpoint,
  type WakeBusEndpointInfo,
  writeBusMetadata,
} from "./endpoint.js";
import {
  type CanonicalWakeBusInstance,
  canonicalizeBusInstance,
  decodeBusCursor,
  encodeBusFrame,
  isPlainRecord,
  parseBusFrame,
  WAKE_BUS_IDLE_EXIT_MS,
  WAKE_BUS_MAX_FRAME_BYTES,
  WAKE_BUS_MAX_PENDING_WRITE_BYTES,
  WAKE_BUS_PROTOCOL_VERSION,
  WAKE_BUS_REPLAY_LIMIT,
  WAKE_BUS_REPLAY_MAX_BYTES,
  type WakeBusClaimHolder,
  type WakeBusCursor,
  type WakeBusDetailResult,
  type WakeBusErrorCode,
  type WakeBusStatusMessage,
  type WakeBusStatusSnapshot,
  type WakeBusSubscribeResult,
} from "./protocol.js";

const BUS_STARTUP_LOCK_FILE = "bus-v1.lock";

export interface WakeBusDaemonOptions {
  readonly agentDir: string;
  readonly now?: () => number;
  readonly idleExitMs?: number;
  readonly log?: (message: string) => void;
}

export class BusDaemonRequestError extends Error {
  readonly code: WakeBusErrorCode;
  readonly holder?: WakeBusClaimHolder;

  constructor(code: WakeBusErrorCode, message: string, holder?: WakeBusClaimHolder) {
    super(message);
    this.name = "BusDaemonRequestError";
    this.code = code;
    if (holder !== undefined) this.holder = holder;
  }
}

interface BusSubscription {
  readonly id: string;
  readonly connectionId: number;
  readonly instanceKey: string;
}

interface BusConnection {
  readonly id: number;
  readonly socket: Socket;
  buffer: Buffer;
  closed: boolean;
  hello?: {
    readonly sessionId: string;
    readonly pid?: number;
    readonly projectDir: string;
  };
  readonly subscriptions: Map<string, BusSubscription>;
}

interface ReplayEntry {
  readonly seq: number;
  readonly event: WakeEvent;
  readonly bytes: number;
}

interface BusInstance {
  readonly key: string;
  readonly instance: CanonicalWakeBusInstance;
  readonly sourceId: string;
  readonly layer: "user" | "project";
  readonly projectRoot?: string;
  readonly file: string;
  readonly canonicalParams?: string;
  epoch: string;
  seq: number;
  replay: ReplayEntry[];
  replayBytes: number;
  handle: LoadedWakeSource;
  exclusive: boolean;
  claim?: { readonly sessionId: string; readonly pid?: number; readonly connectionId: number };
  readonly subscriptions: Map<string, BusSubscription>;
  started: boolean;
  lastEventAt?: number;
  lastError?: string;
}

interface LoadBusSourceOptions {
  readonly paths: WakeBusEndpointInfo;
  readonly instance: CanonicalWakeBusInstance;
  readonly now: () => number;
  readonly log: (message: string) => void;
  readonly notify: (message: string) => void;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function requestId(message: Record<string, unknown>): string | undefined {
  return typeof message.id === "string" && message.id.length > 0 ? message.id : undefined;
}

function rejectShapeInstance(raw: unknown): string | undefined {
  if (!isPlainRecord(raw)) return "instance must be an object";
  if (raw.layer !== "user" && raw.layer !== "project") {
    return 'instance.layer must be "user" or "project"';
  }
  if (typeof raw.file !== "string") return "instance.file must be a string";
  if (typeof raw.sourceId !== "string") return "instance.sourceId must be a string";
  if (raw.layer === "project" && typeof raw.projectRoot !== "string") {
    return "project instance.projectRoot must be a string";
  }
  if (raw.params !== undefined && !isPlainRecord(raw.params)) {
    return "instance.params must be an object";
  }
  return undefined;
}

/**
 * Load one source instance in the daemon: path confinement, trust recheck,
 * config parse, shape validation, effective params and bus state bind.
 */
export async function loadBusSourceInstance(
  options: LoadBusSourceOptions,
): Promise<{ readonly handle: LoadedWakeSource; readonly exclusive: boolean }> {
  const { paths, instance, now, log, notify } = options;
  const expectedDir =
    instance.layer === "project"
      ? projectWakeSourcesDirectory(instance.projectRoot ?? "")
      : userWakeSourcesDirectory(paths.agentDir);
  let realExpectedDir: string;
  try {
    realExpectedDir = await realpath(expectedDir);
  } catch {
    throw new BusDaemonRequestError(
      "invalid-request",
      `source directory does not exist: ${expectedDir}`,
    );
  }
  if (dirname(instance.file) !== realExpectedDir) {
    throw new BusDaemonRequestError(
      "invalid-request",
      `source file is not directly inside ${realExpectedDir}`,
    );
  }
  let trustMap = new Map<string, string>();
  if (instance.layer === "project") {
    const rawTrust = await readSourceTrust(sourceTrustPath(paths.agentDir));
    trustMap = new Map(rawTrust);
    for (const [file, hash] of rawTrust) {
      try {
        trustMap.set(realpathSync(file), hash);
      } catch {
        // A trust entry for a missing file cannot match a live source file.
      }
    }
  }
  const checked = await checkWakeSourceFile({
    layer: instance.layer,
    file: instance.file,
    trustMap,
    now,
    log,
    notify,
    importModule: (url) => import(url),
    readTextFile: readWakeSourceText,
  });
  if (checked.source === undefined || checked.context === undefined) {
    const code = checked.code ?? "load-failed";
    if (code === "trust-required" || code === "trust-changed") {
      throw new BusDaemonRequestError(
        "source-trust",
        `source ${instance.file} is not trusted: ${checked.reason ?? code}`,
      );
    }
    throw new BusDaemonRequestError(
      "load-failed",
      `could not load source ${instance.sourceId}: ${checked.reason ?? code}`,
    );
  }

  const wantedParams = instance.canonicalParams;
  const configMatches = (checked.canonicalParams ?? undefined) === (wantedParams ?? undefined);
  let source: WakeSource = checked.source;
  let context = checked.context;
  if (!configMatches) {
    if (wantedParams === undefined) {
      context.dispose();
      throw new BusDaemonRequestError(
        "load-failed",
        `source ${instance.sourceId} has fixed config params but the subscription carries none`,
      );
    }
    if (checked.factory === undefined || checked.dir === undefined) {
      context.dispose();
      throw new BusDaemonRequestError(
        "load-failed",
        `source ${instance.sourceId} cannot create a params instance`,
      );
    }
    const params = instance.params ?? (JSON.parse(wantedParams) as Record<string, unknown>);
    context.dispose();
    context = new WakeSourceContextController({
      dir: checked.dir,
      now,
      log,
      notify,
      params,
    });
    let produced: unknown;
    try {
      produced = checked.factory(context.ctx);
    } catch (error) {
      context.dispose();
      throw new BusDaemonRequestError(
        "load-failed",
        `wake source "${instance.sourceId}" factory failed: ${errorMessage(error)}`,
      );
    }
    const shape = checkSourceShape(produced);
    if (!shape.ok) {
      context.dispose();
      throw new BusDaemonRequestError(
        "load-failed",
        `wake source "${instance.sourceId}" is invalid: ${shape.reason}`,
      );
    }
    if (shape.source.id !== instance.sourceId) {
      context.dispose();
      throw new BusDaemonRequestError(
        "load-failed",
        `wake source "${instance.sourceId}" returned id "${shape.source.id}"; params select configuration, not the source id`,
      );
    }
    source = shape.source;
  }

  const statePath = busSourceStatePath(
    paths,
    instance.layer,
    instance.projectRoot,
    instance.sourceId,
    wantedParams,
  );
  const stateStore = new SourceStateStore(statePath);
  try {
    await stateStore.load();
  } catch (error) {
    log(`wake source "${instance.sourceId}": could not load bus state: ${errorMessage(error)}`);
  }
  context.bind(stateStore);
  const handle = new LoadedWakeSource({
    source,
    layer: instance.layer,
    file: instance.file,
    ...(checked.hash === undefined ? {} : { hash: checked.hash }),
    context,
    now,
    log,
    ...(instance.params === undefined ? {} : { params: instance.params }),
    ...(wantedParams === undefined ? {} : { canonicalParams: wantedParams }),
  });
  return { handle, exclusive: handle.exclusive };
}

export function buildStatusSnapshot(instance: {
  instance: CanonicalWakeBusInstance;
  sourceId: string;
  layer: "user" | "project";
  projectRoot?: string;
  file: string;
  canonicalParams?: string;
  subscriptions: ReadonlyMap<string, unknown>;
  epoch: string;
  seq: number;
  exclusive: boolean;
  claim?: { sessionId: string; pid?: number };
  lastEventAt?: number;
  lastError?: string;
}): WakeBusStatusSnapshot {
  return {
    instanceKey: instance.instance.instanceKey,
    sourceId: instance.sourceId,
    layer: instance.layer,
    ...(instance.projectRoot === undefined ? {} : { projectRoot: instance.projectRoot }),
    file: instance.file,
    ...(instance.canonicalParams === undefined
      ? {}
      : { canonicalParams: instance.canonicalParams }),
    subscribers: instance.subscriptions.size,
    epoch: instance.epoch,
    headSeq: instance.seq,
    exclusive: instance.exclusive,
    ...(instance.claim === undefined
      ? {}
      : {
          claim: {
            sessionId: instance.claim.sessionId,
            ...(instance.claim.pid === undefined ? {} : { pid: instance.claim.pid }),
          },
        }),
    ...(instance.lastEventAt === undefined ? {} : { lastEventAt: instance.lastEventAt }),
    ...(instance.lastError === undefined ? {} : { lastError: instance.lastError }),
  };
}

export class WakeBusDaemon {
  readonly paths: WakeBusEndpointInfo;
  readonly nonce: string;
  readonly busId: string;
  private readonly now: () => number;
  private readonly idleExitMs: number;
  private readonly logHook?: (message: string) => void;
  private readonly history: WakeHistoryStore;
  private readonly instances = new Map<string, BusInstance>();
  private readonly pendingInstances = new Map<string, Promise<BusInstance>>();
  private readonly connections = new Map<number, BusConnection>();
  private server?: Server;
  private listening = false;
  private nextConnectionId = 1;
  private nextSubscriptionId = 1;
  private idleTimer?: ReturnType<typeof setTimeout>;
  private stopping?: Promise<void>;
  private stopped = false;
  private readonly stopPromise: Promise<void>;
  private resolveStop!: () => void;
  waitForStop(): Promise<void> {
    return this.stopPromise;
  }

  constructor(options: WakeBusDaemonOptions) {
    this.paths = resolveBusEndpoint(options.agentDir);
    this.now = options.now ?? Date.now;
    this.idleExitMs = options.idleExitMs ?? WAKE_BUS_IDLE_EXIT_MS;
    this.logHook = options.log;
    this.nonce = newBusNonce();
    this.busId = this.nonce;
    this.history = new WakeHistoryStore(this.paths.agentDir, {
      log: (message) => this.writeLog(message),
    });
    this.stopPromise = new Promise<void>((resolveStop) => {
      this.resolveStop = resolveStop;
    });
  }

  async start(): Promise<void> {
    if (this.listening) return;
    await ensureBusRuntimeDirectories(this.paths);
    const releaseLock = await this.acquireStartupLock();
    try {
      const metadata = await readBusMetadata(this.paths);
      if (metadata !== undefined && isProcessAlive(metadata.pid) && metadata.pid !== process.pid) {
        throw new Error(
          `wake bus already running for ${this.paths.agentDir} (pid ${String(metadata.pid)})`,
        );
      }
      try {
        this.server = await this.listenEndpoint();
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error;
        const current = await readBusMetadata(this.paths);
        if (current !== undefined && isProcessAlive(current.pid) && current.pid !== process.pid) {
          throw new Error(
            `wake bus already running for ${this.paths.agentDir} (pid ${String(current.pid)})`,
          );
        }
        if (process.platform !== "win32") {
          await unlink(this.paths.endpoint).catch(() => undefined);
        }
        this.server = await this.listenEndpoint();
      }
      this.listening = true;
      await writeBusMetadata(this.paths, {
        pid: process.pid,
        protocol: this.paths.protocol,
        startedAt: this.now(),
        nonce: this.nonce,
        endpoint: this.paths.endpoint,
      });
      this.writeLog(`bus started pid=${String(process.pid)} endpoint=${this.paths.endpoint}`);
      this.scheduleIdleExit();
    } catch (error) {
      await this.closeServer();
      throw error;
    } finally {
      await releaseLock();
    }
  }

  async stop(): Promise<void> {
    if (this.stopping !== undefined) return await this.stopping;
    this.stopping = this.doStop();
    return await this.stopping;
  }

  /** Test seam: wait until the server is listening. */
  get endpoint(): string {
    return this.paths.endpoint;
  }

  get isListening(): boolean {
    return this.listening;
  }

  private async doStop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    this.listening = false;
    if (this.idleTimer !== undefined) {
      clearTimeout(this.idleTimer);
      this.idleTimer = undefined;
    }
    for (const conn of this.connections.values()) {
      conn.closed = true;
      conn.subscriptions.clear();
      conn.socket.destroy();
    }
    this.connections.clear();
    // Drop every instance (stopping after the map is cleared avoids reentrant
    // cleanup when handle.stop logs or emits late discards).
    const instances = [...this.instances.values()];
    this.instances.clear();
    await Promise.allSettled(instances.map((instance) => this.stopInstanceHandle(instance)));
    await this.closeServer();
    await removeBusMetadataIfNonce(this.paths, this.nonce);
    if (process.platform !== "win32") {
      await unlink(this.paths.endpoint).catch(() => undefined);
    }
    this.writeLog("bus stopped");
    this.resolveStop();
  }

  private async closeServer(): Promise<void> {
    const server = this.server;
    this.server = undefined;
    this.listening = false;
    if (server === undefined) return;
    await new Promise<void>((resolveClose) => {
      server.close(() => resolveClose());
      // destroy keeps close from waiting for idle connections
    });
  }

  private async listenEndpoint(): Promise<Server> {
    return await new Promise<Server>((resolveListen, rejectListen) => {
      const server = createServer((socket) => this.onConnection(socket));
      const onError = (error: Error): void => {
        server.removeListener("listening", onListening);
        rejectListen(error);
      };
      const onListening = (): void => {
        server.removeListener("error", onError);
        server.on("error", (error) => this.writeLog(`bus server error: ${errorMessage(error)}`));
        resolveListen(server);
      };
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(this.paths.endpoint);
    });
  }

  private async acquireStartupLock(): Promise<() => Promise<void>> {
    const lockPath = join(this.paths.runtimeDir, BUS_STARTUP_LOCK_FILE);
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const handle = await open(lockPath, "wx", 0o600);
        await handle.writeFile(JSON.stringify({ pid: process.pid, nonce: this.nonce }), "utf8");
        await handle.close();
        return async () => {
          await unlink(lockPath).catch(() => undefined);
        };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        let holderPid: number | undefined;
        try {
          const text = await readFile(lockPath, "utf8");
          const parsed: unknown = JSON.parse(text);
          if (isPlainRecord(parsed) && typeof parsed.pid === "number") holderPid = parsed.pid;
        } catch {
          holderPid = undefined;
        }
        if (holderPid !== undefined && isProcessAlive(holderPid)) {
          throw new Error(
            `wake bus is starting for ${this.paths.agentDir} (pid ${String(holderPid)})`,
          );
        }
        await unlink(lockPath).catch(() => undefined);
      }
    }
    throw new Error(`could not acquire wake bus startup lock for ${this.paths.agentDir}`);
  }

  private writeLog(message: string): void {
    const line = `${new Date(this.now()).toISOString()} [bus ${String(process.pid)}] ${message}\n`;
    void appendFile(this.paths.logFile, line).catch(() => undefined);
    this.logHook?.(message);
  }

  private scheduleIdleExit(): void {
    if (this.stopped || this.connections.size > 0) return;
    if (this.idleTimer !== undefined) clearTimeout(this.idleTimer);
    const timer = setTimeout(() => {
      this.idleTimer = undefined;
      if (!this.stopped && this.connections.size === 0) void this.stop();
    }, this.idleExitMs);
    timer.unref?.();
    this.idleTimer = timer;
  }

  private clearIdleTimer(): void {
    if (this.idleTimer === undefined) return;
    clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
  }

  private onConnection(socket: Socket): void {
    if (this.stopped) {
      socket.destroy();
      return;
    }
    this.clearIdleTimer();
    const conn: BusConnection = {
      id: this.nextConnectionId++,
      socket,
      buffer: Buffer.alloc(0),
      closed: false,
      subscriptions: new Map(),
    };
    this.connections.set(conn.id, conn);
    socket.setNoDelay?.(true);
    socket.on("data", (chunk: Buffer) => this.onData(conn, chunk));
    socket.on("error", () => {
      // The close handler performs cleanup; swallowing avoids an uncaught error.
    });
    socket.on("close", () => this.onConnectionClosed(conn));
  }

  private onData(conn: BusConnection, chunk: Buffer): void {
    if (conn.closed) return;
    conn.buffer = Buffer.concat([conn.buffer, chunk]);
    for (;;) {
      const newline = conn.buffer.indexOf(0x0a);
      if (newline < 0) break;
      const frameBuffer = conn.buffer.subarray(0, newline);
      conn.buffer = conn.buffer.subarray(newline + 1);
      if (frameBuffer.length > WAKE_BUS_MAX_FRAME_BYTES) {
        this.protocolClose(conn, "protocol-error", "frame exceeds the size limit");
        return;
      }
      const text = frameBuffer.toString("utf8").replace(/\r$/, "");
      this.handleTextFrame(conn, text);
      if (conn.closed) return;
    }
    if (conn.buffer.length > WAKE_BUS_MAX_FRAME_BYTES) {
      this.protocolClose(conn, "protocol-error", "frame exceeds the size limit");
    }
  }

  private handleTextFrame(conn: BusConnection, text: string): void {
    const parsed = parseBusFrame(text);
    if (!parsed.ok) {
      this.protocolClose(conn, "protocol-error", parsed.reason);
      return;
    }
    const message = parsed.message;
    const type = message.type as string;
    if (conn.hello === undefined) {
      if (type !== "hello") {
        this.protocolClose(conn, "protocol-error", "the first frame must be hello");
        return;
      }
      this.handleHello(conn, message);
      return;
    }
    if (type === "hello") {
      this.protocolClose(conn, "protocol-error", "hello was already sent");
      return;
    }
    if (type === "pong") {
      this.protocolClose(conn, "protocol-error", "a client must not send pong");
      return;
    }
    const id = requestId(message);
    if (id === undefined && type !== "ping") {
      this.protocolClose(conn, "protocol-error", "a request needs a non-empty id");
      return;
    }
    if (type === "ping") {
      this.send(conn, {
        v: WAKE_BUS_PROTOCOL_VERSION,
        type: "pong",
        ...(id === undefined ? {} : { id }),
      });
      return;
    }
    void this.routeRequest(conn, message, id as string).catch((error: unknown) => {
      const known = error instanceof BusDaemonRequestError ? error : undefined;
      this.writeLog(`request ${type} failed: ${errorMessage(error)}`);
      if (!conn.closed) {
        this.sendError(
          conn,
          id as string,
          known?.code ?? "internal-error",
          known?.message ?? errorMessage(error),
          known?.holder,
        );
      }
    });
  }

  private handleHello(conn: BusConnection, message: Record<string, unknown>): void {
    const id = requestId(message);
    if (id === undefined) {
      this.protocolClose(conn, "protocol-error", "hello needs a non-empty id");
      return;
    }
    if (message.protocol !== WAKE_BUS_PROTOCOL_VERSION) {
      this.protocolClose(
        conn,
        "protocol-error",
        `unsupported protocol version ${String(message.protocol)}; expected ${String(WAKE_BUS_PROTOCOL_VERSION)}`,
      );
      return;
    }
    if (!isNonEmptyString(message.sessionId)) {
      this.protocolClose(conn, "protocol-error", "hello.sessionId must be a non-empty string");
      return;
    }
    if (
      message.pid !== undefined &&
      (typeof message.pid !== "number" || !Number.isSafeInteger(message.pid) || message.pid <= 0)
    ) {
      this.protocolClose(conn, "protocol-error", "hello.pid must be a positive integer");
      return;
    }
    if (typeof message.projectDir !== "string" || message.projectDir.length === 0) {
      this.protocolClose(conn, "protocol-error", "hello.projectDir must be a directory");
      return;
    }
    let projectDir: string;
    try {
      projectDir = realpathSync(resolve(message.projectDir));
    } catch {
      this.protocolClose(conn, "protocol-error", "hello.projectDir must be an existing directory");
      return;
    }
    conn.hello = {
      sessionId: message.sessionId,
      ...(message.pid === undefined ? {} : { pid: message.pid }),
      projectDir,
    };
    this.send(conn, {
      v: WAKE_BUS_PROTOCOL_VERSION,
      type: "welcome",
      id,
      protocol: WAKE_BUS_PROTOCOL_VERSION,
      pid: process.pid,
      busId: this.busId,
    });
  }

  private async routeRequest(
    conn: BusConnection,
    message: Record<string, unknown>,
    id: string,
  ): Promise<void> {
    const type = message.type as string;
    switch (type) {
      case "subscribe":
        await this.handleSubscribe(conn, id, message);
        return;
      case "unsubscribe":
        await this.handleUnsubscribe(conn, id, message);
        return;
      case "status":
        await this.handleStatus(conn, id);
        return;
      case "reload":
        await this.handleReload(conn, id, message);
        return;
      case "fetchDetail":
        await this.handleFetchDetail(conn, id, message);
        return;
      case "reportOutcome":
        await this.handleReportOutcome(conn, id, message);
        return;
      case "ping":
        this.send(conn, { v: WAKE_BUS_PROTOCOL_VERSION, type: "pong", id });
        return;
      default:
        this.sendError(conn, id, "invalid-request", `unknown request type ${JSON.stringify(type)}`);
    }
  }

  private cursorFor(
    message: Record<string, unknown>,
    conn: BusConnection,
  ): WakeBusCursor | undefined | "invalid" {
    if (message.cursor === undefined) return undefined;
    const cursor = decodeBusCursor(message.cursor);
    if (cursor === undefined) {
      this.protocolClose(conn, "protocol-error", "cursor must be {epoch, seq}");
      return "invalid";
    }
    return cursor;
  }

  private async handleSubscribe(
    conn: BusConnection,
    id: string,
    message: Record<string, unknown>,
  ): Promise<void> {
    const shapeProblem = rejectShapeInstance(message.instance);
    if (shapeProblem !== undefined) {
      this.protocolClose(conn, "protocol-error", shapeProblem);
      return;
    }
    const cursor = this.cursorFor(message, conn);
    if (cursor === "invalid") return;
    const hello = conn.hello as NonNullable<BusConnection["hello"]>;
    const canonical = canonicalizeBusInstance(message.instance, {
      expectedProjectRoot: hello.projectDir,
    });
    if (!canonical.ok) {
      if (canonical.code === "cross-project") {
        this.sendError(conn, id, canonical.code, canonical.reason);
      } else {
        this.sendError(conn, id, canonical.code, canonical.reason);
      }
      return;
    }
    const instance = canonical.instance;
    let busInstance: BusInstance;
    try {
      busInstance = await this.getOrCreateInstance(instance);
    } catch (error) {
      if (error instanceof BusDaemonRequestError) {
        this.sendError(conn, id, error.code, error.message, error.holder);
      } else {
        throw error;
      }
      return;
    }
    if (conn.closed) {
      this.cleanupOrphanLater(busInstance);
      return;
    }
    if (busInstance.exclusive) {
      const claim = busInstance.claim;
      if (claim !== undefined && claim.connectionId !== conn.id) {
        this.sendError(
          conn,
          id,
          "exclusive-claimed",
          `source ${busInstance.sourceId} is already watched by session ${claim.sessionId}`,
          {
            sessionId: claim.sessionId,
            ...(claim.pid === undefined ? {} : { pid: claim.pid }),
          },
        );
        return;
      }
      if (claim === undefined) {
        busInstance.claim = {
          sessionId: hello.sessionId,
          ...(hello.pid === undefined ? {} : { pid: hello.pid }),
          connectionId: conn.id,
        };
      }
    }
    const subscriptionId = `sub-${String(this.nextSubscriptionId++)}`;
    const subscription: BusSubscription = {
      id: subscriptionId,
      connectionId: conn.id,
      instanceKey: busInstance.key,
    };
    conn.subscriptions.set(subscriptionId, subscription);
    busInstance.subscriptions.set(subscriptionId, subscription);

    let baseline = true;
    let replayEntries: ReplayEntry[] = [];
    if (
      cursor !== undefined &&
      cursor.epoch === busInstance.epoch &&
      cursor.seq <= busInstance.seq
    ) {
      if (cursor.seq === busInstance.seq) {
        baseline = false;
      } else {
        const first = busInstance.replay[0];
        if (first !== undefined && first.seq <= cursor.seq + 1) {
          baseline = false;
          replayEntries = busInstance.replay.filter((entry) => entry.seq > cursor.seq);
        }
      }
    }
    const result: WakeBusSubscribeResult = {
      subscriptionId,
      instanceKey: busInstance.instance.instanceKey,
      epoch: busInstance.epoch,
      headSeq: busInstance.seq,
      baseline,
    };
    this.send(conn, {
      v: WAKE_BUS_PROTOCOL_VERSION,
      type: "subscribed",
      id,
      ...result,
    });
    for (const entry of replayEntries) {
      this.sendEvent(conn, subscriptionId, busInstance, entry.seq, entry.event);
    }
    if (!busInstance.started) {
      busInstance.started = true;
      busInstance.handle.start(
        (event) => this.publish(busInstance, event),
        (discard) => this.recordDiscard(busInstance, discard),
      );
    }
  }

  private async handleUnsubscribe(
    conn: BusConnection,
    id: string,
    message: Record<string, unknown>,
  ): Promise<void> {
    if (!isNonEmptyString(message.subscriptionId)) {
      this.protocolClose(conn, "protocol-error", "unsubscribe.subscriptionId must be a string");
      return;
    }
    const subscription = conn.subscriptions.get(message.subscriptionId);
    if (subscription === undefined) {
      this.sendError(conn, id, "not-subscribed", "no subscription with that id on this connection");
      return;
    }
    this.removeSubscription(conn, subscription);
    this.send(conn, { v: WAKE_BUS_PROTOCOL_VERSION, type: "ok", id });
  }

  private async handleStatus(conn: BusConnection, id: string): Promise<void> {
    const instances = [...this.instances.values()].map((instance) => buildStatusSnapshot(instance));
    this.send(conn, {
      v: WAKE_BUS_PROTOCOL_VERSION,
      type: "ok",
      id,
      instances,
    });
  }

  private async handleReportOutcome(
    conn: BusConnection,
    id: string,
    message: Record<string, unknown>,
  ): Promise<void> {
    if (!isNonEmptyString(message.sourceId) || !isNonEmptyString(message.key)) {
      this.protocolClose(conn, "protocol-error", "reportOutcome needs sourceId and key strings");
      return;
    }
    const at = message.at;
    if (typeof at !== "number" || !Number.isFinite(at)) {
      this.protocolClose(conn, "protocol-error", "reportOutcome.at must be a finite number");
      return;
    }
    if (typeof message.loopId !== "string") {
      this.protocolClose(conn, "protocol-error", "reportOutcome.loopId must be a string");
      return;
    }
    const outcome = message.outcome;
    if (
      outcome !== "woke" &&
      outcome !== "merged" &&
      outcome !== "deduped" &&
      outcome !== "pending" &&
      outcome !== "dropped" &&
      outcome !== "invalid"
    ) {
      this.protocolClose(conn, "protocol-error", "reportOutcome.outcome is not a known outcome");
      return;
    }
    this.history.recordOutcome(message.sourceId, {
      at,
      key: message.key,
      loopId: message.loopId,
      outcome,
    });
    this.send(conn, { v: WAKE_BUS_PROTOCOL_VERSION, type: "ok", id });
  }

  private async handleReload(
    conn: BusConnection,
    id: string,
    message: Record<string, unknown>,
  ): Promise<void> {
    const shapeProblem = rejectShapeInstance(message.instance);
    if (shapeProblem !== undefined) {
      this.protocolClose(conn, "protocol-error", shapeProblem);
      return;
    }
    const hello = conn.hello as NonNullable<BusConnection["hello"]>;
    const canonical = canonicalizeBusInstance(message.instance, {
      expectedProjectRoot: hello.projectDir,
    });
    if (!canonical.ok) {
      this.sendError(conn, id, canonical.code, canonical.reason);
      return;
    }
    const instance = this.instances.get(canonical.instance.instanceKey);
    if (instance === undefined) {
      this.sendError(conn, id, "not-subscribed", "instance is not active on this bus");
      return;
    }
    let fresh: { readonly handle: LoadedWakeSource; readonly exclusive: boolean };
    let instanceRef: BusInstance | undefined = instance;
    try {
      fresh = await loadBusSourceInstance({
        paths: this.paths,
        instance: canonical.instance,
        now: this.now,
        log: (messageText) => {
          this.writeLog(messageText);
          const current = instanceRef;
          if (current !== undefined && /watch failed/.test(messageText)) {
            current.lastError = messageText;
            this.broadcastStatus(current, "watch-failed", messageText);
          }
        },
        notify: (messageText) => {
          this.writeLog(`notify: ${messageText}`);
          const current = instanceRef;
          if (current !== undefined) this.broadcastStatus(current, "notify", messageText);
        },
      });
    } catch (error) {
      if (error instanceof BusDaemonRequestError) {
        this.sendError(conn, id, error.code, error.message, error.holder);
        return;
      }
      throw error;
    }
    const oldHandle = instance.handle;
    await oldHandle.stop();
    if (this.instances.get(instance.key) !== instance) {
      await fresh.handle.discard();
      if (!conn.closed)
        this.sendError(conn, id, "not-subscribed", "instance stopped during reload");
      return;
    }
    await fresh.handle.reloadState().catch(() => undefined);
    instance.handle = fresh.handle;
    instance.exclusive = fresh.exclusive;
    instance.epoch = `${this.busId}:${randomUUID()}`;
    instance.seq = 0;
    instance.replay = [];
    instance.replayBytes = 0;
    instance.started = false;
    if (instance.exclusive) {
      const claimValid =
        instance.claim !== undefined &&
        [...instance.subscriptions.values()].some(
          (sub) => sub.connectionId === instance.claim?.connectionId,
        );
      if (!claimValid) {
        const first = [...instance.subscriptions.values()][0];
        if (first !== undefined) {
          const firstConn = this.connections.get(first.connectionId);
          const firstHello = firstConn?.hello;
          instance.claim =
            firstConn !== undefined && firstHello !== undefined
              ? {
                  sessionId: firstHello.sessionId,
                  ...(firstHello.pid === undefined ? {} : { pid: firstHello.pid }),
                  connectionId: firstConn.id,
                }
              : undefined;
        } else {
          instance.claim = undefined;
        }
      }
    } else {
      instance.claim = undefined;
    }
    instanceRef = instance;
    this.send(conn, {
      v: WAKE_BUS_PROTOCOL_VERSION,
      type: "ok",
      id,
      epoch: instance.epoch,
    });
    this.broadcastStatus(instance, "reloaded", undefined, instance.epoch);
    if (instance.subscriptions.size > 0) {
      instance.started = true;
      instance.handle.start(
        (event) => this.publish(instance, event),
        (discard) => this.recordDiscard(instance, discard),
      );
    }
  }

  private async handleFetchDetail(
    conn: BusConnection,
    id: string,
    message: Record<string, unknown>,
  ): Promise<void> {
    if (!isNonEmptyString(message.sourceId) || !isNonEmptyString(message.key)) {
      this.protocolClose(conn, "protocol-error", "fetchDetail needs sourceId and key strings");
      return;
    }
    const hello = conn.hello as NonNullable<BusConnection["hello"]>;
    let handle: LoadedWakeSource | undefined;
    let temporary: LoadedWakeSource | undefined;
    if (message.instance !== undefined) {
      const shapeProblem = rejectShapeInstance(message.instance);
      if (shapeProblem !== undefined) {
        this.protocolClose(conn, "protocol-error", shapeProblem);
        return;
      }
      const canonical = canonicalizeBusInstance(message.instance, {
        expectedProjectRoot: hello.projectDir,
      });
      if (!canonical.ok) {
        this.sendError(conn, id, canonical.code, canonical.reason);
        return;
      }
      if (canonical.instance.sourceId !== message.sourceId) {
        this.sendError(conn, id, "invalid-request", "instance.sourceId does not match sourceId");
        return;
      }
      const active = this.instances.get(canonical.instance.instanceKey);
      if (active !== undefined) {
        handle = active.handle;
      } else {
        try {
          temporary = (
            await loadBusSourceInstance({
              paths: this.paths,
              instance: canonical.instance,
              now: this.now,
              log: (line) => this.writeLog(line),
              notify: (line) => this.writeLog(`notify: ${line}`),
            })
          ).handle;
        } catch (error) {
          if (error instanceof BusDaemonRequestError) {
            this.sendError(conn, id, error.code, error.message, error.holder);
            return;
          }
          throw error;
        }
        handle = temporary;
      }
    } else {
      const matches = [...this.instances.values()].filter(
        (instance) => instance.sourceId === message.sourceId,
      );
      if (matches.length !== 1 || matches[0] === undefined) {
        this.sendError(
          conn,
          id,
          "invalid-request",
          matches.length === 0
            ? "fetchDetail needs the instance when the source is not loaded"
            : "fetchDetail is ambiguous without instance; pass the instance ref",
        );
        return;
      }
      handle = matches[0].handle;
    }
    try {
      if (!handle.hasDetail()) {
        throw new BusDaemonRequestError(
          "invalid-request",
          `Wake source "${message.sourceId}" does not support fetchDetail(key).`,
        );
      }
      let value: unknown;
      try {
        value = await handle.fetchDetail(message.key);
      } catch (error) {
        throw new BusDaemonRequestError(
          "load-failed",
          `Wake source "${message.sourceId}" failed to fetch detail for key "${message.key}": ${errorMessage(error)}.`,
        );
      }
      if (value === undefined) {
        throw new BusDaemonRequestError(
          "invalid-request",
          `Wake source "${message.sourceId}" has no detail for unknown key "${message.key}".`,
        );
      }
      const serialized = serializeWakePayload(value);
      if (serialized === undefined) {
        throw new BusDaemonRequestError(
          "invalid-request",
          `Wake source "${message.sourceId}" returned detail for key "${message.key}" with no serializable text.`,
        );
      }
      const bounded = boundWakePayload(serialized, WAKE_DETAIL_MAX_CHARS);
      const result: WakeBusDetailResult = { text: bounded.text, truncated: bounded.truncated };
      this.send(conn, {
        v: WAKE_BUS_PROTOCOL_VERSION,
        type: "detail",
        id,
        ...result,
      });
    } finally {
      if (temporary !== undefined) await temporary.discard().catch(() => undefined);
    }
  }

  private async getOrCreateInstance(instance: CanonicalWakeBusInstance): Promise<BusInstance> {
    const existing = this.instances.get(instance.instanceKey);
    if (existing !== undefined) return existing;
    const pending = this.pendingInstances.get(instance.instanceKey);
    if (pending !== undefined) return await pending;
    const creation = this.createInstance(instance).finally(() => {
      this.pendingInstances.delete(instance.instanceKey);
    });
    this.pendingInstances.set(instance.instanceKey, creation);
    return await creation;
  }

  private async createInstance(instance: CanonicalWakeBusInstance): Promise<BusInstance> {
    let instanceRef: BusInstance | undefined;
    const log = (messageText: string): void => {
      this.writeLog(messageText);
      const current = instanceRef;
      if (current !== undefined && /watch failed/.test(messageText)) {
        current.lastError = messageText;
        this.broadcastStatus(current, "watch-failed", messageText);
      }
    };
    const notify = (messageText: string): void => {
      this.writeLog(`notify: ${messageText}`);
      const current = instanceRef;
      if (current !== undefined) this.broadcastStatus(current, "notify", messageText);
    };
    const loaded = await loadBusSourceInstance({
      paths: this.paths,
      instance,
      now: this.now,
      log,
      notify,
    });
    if (this.stopped) {
      await loaded.handle.stop().catch(() => undefined);
      throw new BusDaemonRequestError("invalid-request", "bus is stopping");
    }
    const created: BusInstance = {
      key: instance.instanceKey,
      instance,
      sourceId: instance.sourceId,
      layer: instance.layer,
      ...(instance.projectRoot === undefined ? {} : { projectRoot: instance.projectRoot }),
      file: instance.file,
      ...(instance.canonicalParams === undefined
        ? {}
        : { canonicalParams: instance.canonicalParams }),
      epoch: `${this.busId}:${randomUUID()}`,
      seq: 0,
      replay: [],
      replayBytes: 0,
      handle: loaded.handle,
      exclusive: loaded.exclusive,
      subscriptions: new Map(),
      started: false,
    };
    instanceRef = created;
    this.instances.set(instance.instanceKey, created);
    return created;
  }

  private cleanupOrphanLater(instance: BusInstance): void {
    setImmediate(() => {
      void this.removeInstanceIfEmpty(instance).catch((error: unknown) => {
        this.writeLog(`cleanup instance failed: ${errorMessage(error)}`);
      });
    }).unref?.();
  }

  private async removeInstanceIfEmpty(instance: BusInstance): Promise<void> {
    if (instance.subscriptions.size > 0) return;
    if (this.instances.get(instance.key) === instance) {
      this.instances.delete(instance.key);
    }
    if (instance.claim !== undefined) {
      instance.claim = undefined;
    }
    await this.stopInstanceHandle(instance);
  }

  private async stopInstanceHandle(instance: BusInstance): Promise<void> {
    try {
      await instance.handle.stop();
    } catch (error) {
      this.writeLog(`stopping source ${instance.sourceId} failed: ${errorMessage(error)}`);
    }
  }

  private removeSubscription(conn: BusConnection, subscription: BusSubscription): void {
    conn.subscriptions.delete(subscription.id);
    const instance = this.instances.get(subscription.instanceKey);
    if (instance === undefined) return;
    instance.subscriptions.delete(subscription.id);
    const stillSubscribedOnConnection = [...instance.subscriptions.values()].some(
      (other) => other.connectionId === conn.id,
    );
    if (
      !stillSubscribedOnConnection &&
      instance.claim !== undefined &&
      instance.claim.connectionId === conn.id
    ) {
      instance.claim = undefined;
    }
    if (instance.subscriptions.size === 0) {
      this.instances.delete(instance.key);
      if (instance.claim !== undefined) instance.claim = undefined;
      void this.stopInstanceHandle(instance).catch((error: unknown) => {
        this.writeLog(`stopping idle source ${instance.sourceId} failed: ${errorMessage(error)}`);
      });
    }
  }

  private onConnectionClosed(conn: BusConnection): void {
    if (conn.closed) {
      // Cleanup already ran; still make sure the connection leaves the map.
      this.connections.delete(conn.id);
      return;
    }
    conn.closed = true;
    for (const subscription of [...conn.subscriptions.values()]) {
      this.removeSubscription(conn, subscription);
    }
    conn.subscriptions.clear();
    this.connections.delete(conn.id);
    this.scheduleIdleExit();
  }

  private publish(instance: BusInstance, event: WakeEvent): void {
    if (this.stopped || this.instances.get(instance.key) !== instance) return;
    instance.seq += 1;
    const seq = instance.seq;
    instance.lastEventAt = this.now();
    const bytes = Buffer.byteLength(JSON.stringify(event), "utf8");
    instance.replay.push({ seq, event, bytes });
    instance.replayBytes += bytes;
    while (
      instance.replay.length > 1 &&
      (instance.replay.length > WAKE_BUS_REPLAY_LIMIT ||
        instance.replayBytes > WAKE_BUS_REPLAY_MAX_BYTES)
    ) {
      const dropped = instance.replay.shift();
      if (dropped !== undefined) instance.replayBytes -= dropped.bytes;
    }
    for (const subscription of [...instance.subscriptions.values()]) {
      const conn = this.connections.get(subscription.connectionId);
      if (conn === undefined || conn.closed) continue;
      this.sendEvent(conn, subscription.id, instance, seq, event);
    }
  }

  private recordDiscard(instance: BusInstance, discard: WakeEmitDiscard): void {
    this.history.recordOutcome(instance.sourceId, {
      at: discard.at,
      key: discard.key,
      loopId: "",
      outcome: discard.outcome,
    });
  }

  private broadcastStatus(
    instance: BusInstance,
    kind: string,
    message?: string,
    epoch?: string,
  ): void {
    for (const subscription of [...instance.subscriptions.values()]) {
      const conn = this.connections.get(subscription.connectionId);
      if (conn === undefined || conn.closed) continue;
      const status: WakeBusStatusMessage = {
        subscriptionId: subscription.id,
        instanceKey: instance.key,
        kind,
        ...(message === undefined ? {} : { message }),
        ...(epoch === undefined ? {} : { epoch }),
      };
      this.send(conn, {
        v: WAKE_BUS_PROTOCOL_VERSION,
        type: "status",
        ...status,
      });
    }
  }

  private sendEvent(
    conn: BusConnection,
    subscriptionId: string,
    instance: BusInstance,
    seq: number,
    event: WakeEvent,
  ): void {
    this.send(conn, {
      v: WAKE_BUS_PROTOCOL_VERSION,
      type: "event",
      subscriptionId,
      instanceKey: instance.key,
      sourceId: instance.sourceId,
      seq,
      event,
    });
  }

  private sendError(
    conn: BusConnection,
    id: string,
    code: WakeBusErrorCode,
    message: string,
    holder?: WakeBusClaimHolder,
  ): void {
    this.send(conn, {
      v: WAKE_BUS_PROTOCOL_VERSION,
      type: "error",
      id,
      code,
      message,
      ...(holder === undefined ? {} : { holder }),
    });
  }

  private send(conn: BusConnection, message: Record<string, unknown>): void {
    if (conn.closed || conn.socket.destroyed) return;
    if (conn.socket.writableLength > WAKE_BUS_MAX_PENDING_WRITE_BYTES) {
      conn.closed = true;
      conn.socket.destroy();
      this.onConnectionClosed(conn);
      return;
    }
    const frame = encodeBusFrame(message);
    try {
      conn.socket.write(frame);
    } catch {
      conn.socket.destroy();
    }
  }

  private protocolClose(conn: BusConnection, code: WakeBusErrorCode, message: string): void {
    if (conn.closed) return;
    const id = undefined;
    const frame = encodeBusFrame({
      v: WAKE_BUS_PROTOCOL_VERSION,
      type: "error",
      ...(id === undefined ? {} : { id }),
      code,
      message,
    });
    conn.closed = true;
    try {
      conn.socket.end(frame);
    } catch {
      conn.socket.destroy();
    }
    for (const subscription of [...conn.subscriptions.values()]) {
      this.removeSubscription(conn, subscription);
    }
    conn.subscriptions.clear();
    this.connections.delete(conn.id);
    this.scheduleIdleExit();
    // Give the error frame a tick to flush before forcing the closed socket.
    const socket = conn.socket;
    setTimeout(() => {
      if (!socket.destroyed) socket.destroy();
    }, 50).unref?.();
  }
}

export function parseDaemonArgs(argv: readonly string[]): { readonly agentDir: string } {
  let agentDir: string | undefined;
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === "--agent-dir") {
      agentDir = argv[index + 1];
      index += 1;
    } else if (arg === "--protocol") {
      const value = argv[index + 1];
      if (value !== String(WAKE_BUS_PROTOCOL_VERSION)) {
        throw new Error(`unsupported --protocol ${String(value)}`);
      }
      index += 1;
    }
  }
  if (agentDir === undefined || agentDir.length === 0) {
    throw new Error("usage: entry --agent-dir <dir> --protocol 1");
  }
  return { agentDir };
}

export async function runBusDaemon(argv: readonly string[]): Promise<number> {
  const args = parseDaemonArgs(argv);
  const daemon = new WakeBusDaemon({ agentDir: args.agentDir });
  const shutdown = (): void => {
    void daemon.stop().finally(() => {
      process.exit(0);
    });
  };
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
  process.once("SIGHUP", shutdown);
  try {
    await daemon.start();
  } catch (error) {
    // Losing a startup race is ordinary: another daemon owns the endpoint.
    const text = errorMessage(error);
    if (!text.includes("already running") && !text.includes("is starting")) {
      process.stderr.write(`wake bus: ${text}\n`);
      return 1;
    }
    return 0;
  }
  await daemon.waitForStop();
  return 0;
}
