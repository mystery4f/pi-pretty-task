/**
 * Client for the machine-wide wake source bus (ADR-0064). It launches the
 * daemon on demand, keeps one connection per pi session, re-subscribes every
 * active subscription with its last cursor after a reconnect, and reports a
 * local fallback after the connection has been down for the fallback window.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { spawn } from "node:child_process";
import { createConnection, type Socket } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type { WakeEvent } from "../contract.js";
import { resolveBusEndpoint } from "./endpoint.js";
import {
  isPlainRecord,
  parseBusFrame,
  WAKE_BUS_FALLBACK_AFTER_MS,
  WAKE_BUS_MAX_FRAME_BYTES,
  WAKE_BUS_MAX_MISSED_PONGS,
  WAKE_BUS_PING_INTERVAL_MS,
  WAKE_BUS_PROTOCOL_VERSION,
  WAKE_BUS_RECONNECT_MAX_MS,
  WAKE_BUS_RECONNECT_MIN_MS,
  WAKE_BUS_REQUEST_TIMEOUT_MS,
  WAKE_BUS_START_TIMEOUT_MS,
  type WakeBusClaimHolder,
  WakeBusClientError,
  type WakeBusCursor,
  type WakeBusDetailResult,
  type WakeBusErrorCode,
  type WakeBusInstanceRef,
  type WakeBusStatusSnapshot,
  type WakeBusSubscribeResult,
} from "./protocol.js";

export type WakeBusClientMode =
  | "idle"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "fallback"
  | "stopped";

export interface WakeBusSubscriptionEvent {
  readonly subscriptionId: string;
  readonly instanceKey: string;
  readonly sourceId: string;
  readonly epoch: string;
  readonly seq: number;
  readonly event: WakeEvent;
}

export interface WakeBusSubscriptionStatus {
  readonly subscriptionId: string;
  readonly instanceKey: string;
  readonly kind: string;
  readonly message?: string;
  readonly epoch?: string;
  readonly code?: WakeBusErrorCode;
  readonly holder?: WakeBusClaimHolder;
}

export interface WakeBusSubscriptionHandlers {
  readonly onEvent: (event: WakeBusSubscriptionEvent) => void;
  readonly onStatus?: (status: WakeBusSubscriptionStatus) => void;
  readonly onBaseline?: (result: WakeBusSubscribeResult) => void;
}

export interface WakeBusSubscribeOptions {
  readonly cursor?: WakeBusCursor;
  readonly handlers: WakeBusSubscriptionHandlers;
}

export interface WakeBusSubscriptionHandle {
  readonly id: string;
  readonly instanceKey: string;
  readonly initial: WakeBusSubscribeResult;
  unsubscribe(): Promise<void>;
}

export interface WakeBusClientCallbacks {
  readonly onConnected?: (reconnected: boolean) => void;
  readonly onDisconnected?: (message?: string) => void;
  readonly onFallback?: () => void;
  readonly onStateChange?: (mode: WakeBusClientMode) => void;
}

export interface WakeBusClientOptions {
  readonly agentDir: string;
  readonly sessionId: string;
  readonly projectDir?: string;
  readonly pid?: number;
  readonly now?: () => number;
  readonly log?: (message: string) => void;
  readonly callbacks?: WakeBusClientCallbacks;
}

interface PendingRequest {
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
  readonly timer: ReturnType<typeof setTimeout>;
  readonly subscribeEntry?: ClientSubscription;
}

interface ClientSubscription {
  readonly localId: string;
  readonly location: WakeBusInstanceRef;
  readonly handlers: WakeBusSubscriptionHandlers;
  cursor?: WakeBusCursor;
  remoteSubscriptionId?: string;
  instanceKey?: string;
  epoch?: string;
  removed: boolean;
}

const BUS_ERROR_CODES: readonly WakeBusErrorCode[] = [
  "invalid-request",
  "protocol-error",
  "cross-project",
  "source-trust",
  "load-failed",
  "exclusive-claimed",
  "not-subscribed",
  "disconnected",
  "timeout",
  "internal-error",
];

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function readErrorCode(value: unknown): WakeBusErrorCode {
  return typeof value === "string" && (BUS_ERROR_CODES as readonly string[]).includes(value)
    ? (value as WakeBusErrorCode)
    : "protocol-error";
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isWakeBusSubscribeResult(value: unknown): value is WakeBusSubscribeResult {
  if (!isPlainRecord(value)) return false;
  return (
    isNonEmptyString(value.subscriptionId) &&
    isNonEmptyString(value.instanceKey) &&
    isNonEmptyString(value.epoch) &&
    typeof value.headSeq === "number" &&
    Number.isSafeInteger(value.headSeq) &&
    value.headSeq >= 0 &&
    typeof value.baseline === "boolean"
  );
}

export class WakeBusClient {
  private readonly agentDir: string;
  private readonly sessionId: string;
  private readonly projectDir: string;
  private readonly pid: number;
  private readonly now: () => number;
  private readonly logHook?: (message: string) => void;
  private readonly callbacks?: WakeBusClientCallbacks;
  private readonly endpoint: string;
  private socket?: Socket;
  private buffer = Buffer.alloc(0);
  private requestSeq = 0;
  private localSubscriptionSeq = 0;
  private readonly pending = new Map<string, PendingRequest>();
  private readonly subscriptions = new Map<string, ClientSubscription>();
  private readonly remoteToLocal = new Map<string, string>();
  private modeValue: WakeBusClientMode = "idle";
  private stopping = false;
  private connecting?: Promise<void>;
  private reconnectTimer?: ReturnType<typeof setTimeout>;
  private fallbackTimer?: ReturnType<typeof setTimeout>;
  private pingTimer?: ReturnType<typeof setInterval>;
  private reconnectAttempts = 0;
  private fallbackNotified = false;
  private lastPongAt = 0;
  private busId?: string;

  constructor(options: WakeBusClientOptions) {
    if (!isNonEmptyString(options.agentDir)) throw new Error("agentDir is required");
    if (!isNonEmptyString(options.sessionId)) throw new Error("sessionId is required");
    this.agentDir = options.agentDir;
    this.sessionId = options.sessionId;
    this.projectDir = options.projectDir ?? process.cwd();
    this.pid = options.pid ?? process.pid;
    this.now = options.now ?? Date.now;
    this.logHook = options.log;
    this.callbacks = options.callbacks;
    this.endpoint = resolveBusEndpoint(options.agentDir).endpoint;
  }

  get mode(): WakeBusClientMode {
    return this.modeValue;
  }

  get connected(): boolean {
    return this.modeValue === "connected" && this.socket !== undefined;
  }

  get currentBusId(): string | undefined {
    return this.busId;
  }

  /**
   * Connect (starting the daemon when needed) or begin reconnecting. The first
   * attempt resolves once it succeeded or failed; later retries run in the
   * background.
   */
  async start(): Promise<WakeBusClientMode> {
    if (this.modeValue === "connected") return this.modeValue;
    this.stopping = false;
    this.setMode("connecting");
    this.clearReconnectTimer();
    try {
      await this.attemptConnect();
      this.clearFallbackTimer();
      this.reconnectAttempts = 0;
      this.fallbackNotified = false;
      this.setMode("connected");
      this.startHeartbeat();
      this.invoke(() => this.callbacks?.onConnected?.(false));
    } catch (error) {
      this.writeLog(`connect failed: ${errorMessage(error)}`);
      this.setMode("reconnecting");
      this.scheduleReconnect();
      this.scheduleFallback();
    }
    return this.modeValue;
  }

  async stop(): Promise<void> {
    this.stopping = true;
    this.clearReconnectTimer();
    this.clearFallbackTimer();
    this.stopHeartbeat();
    this.setMode("stopped");
    this.rejectAllPending(new WakeBusClientError("disconnected", "wake bus client stopped"));
    this.remoteToLocal.clear();
    for (const entry of this.subscriptions.values()) {
      entry.removed = true;
      entry.remoteSubscriptionId = undefined;
    }
    this.subscriptions.clear();
    const socket = this.socket;
    this.socket = undefined;
    this.buffer = Buffer.alloc(0);
    if (socket !== undefined) socket.destroy();
  }

  async subscribe(
    location: WakeBusInstanceRef,
    options: WakeBusSubscribeOptions,
  ): Promise<WakeBusSubscriptionHandle> {
    if (!this.connected) {
      throw new WakeBusClientError("disconnected", "wake bus is not connected");
    }
    if (!isPlainRecord(location)) {
      throw new WakeBusClientError("invalid-request", "instance must be an object");
    }
    this.localSubscriptionSeq += 1;
    const localId = `sub-local-${String(this.localSubscriptionSeq)}`;
    const entry: ClientSubscription = {
      localId,
      location,
      handlers: options.handlers,
      ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
      removed: false,
    };
    this.subscriptions.set(localId, entry);
    let result: WakeBusSubscribeResult;
    try {
      result = await this.subscribeRemote(entry);
    } catch (error) {
      entry.removed = true;
      this.subscriptions.delete(localId);
      if (entry.remoteSubscriptionId !== undefined) {
        this.remoteToLocal.delete(entry.remoteSubscriptionId);
      }
      throw error;
    }
    return {
      id: localId,
      instanceKey: result.instanceKey,
      initial: result,
      unsubscribe: async () => {
        await this.unsubscribeEntry(entry);
      },
    };
  }

  async status(): Promise<WakeBusStatusSnapshot[]> {
    const response = await this.request<Record<string, unknown>>("status", {});
    if (!Array.isArray(response.instances)) {
      throw new WakeBusClientError("protocol-error", "status response is missing instances");
    }
    return response.instances as WakeBusStatusSnapshot[];
  }

  async reload(location: WakeBusInstanceRef): Promise<string> {
    const response = await this.request<Record<string, unknown>>("reload", { instance: location });
    if (!isNonEmptyString(response.epoch)) {
      throw new WakeBusClientError("protocol-error", "reload response is missing epoch");
    }
    return response.epoch;
  }

  async fetchDetail(
    sourceId: string,
    key: string,
    location?: WakeBusInstanceRef,
  ): Promise<WakeBusDetailResult> {
    const response = await this.request<Record<string, unknown>>("fetchDetail", {
      sourceId,
      key,
      ...(location === undefined ? {} : { instance: location }),
    });
    if (typeof response.text !== "string" || typeof response.truncated !== "boolean") {
      throw new WakeBusClientError("protocol-error", "detail response is malformed");
    }
    return { text: response.text, truncated: response.truncated };
  }

  async reportOutcome(input: {
    readonly sourceId: string;
    readonly key: string;
    readonly at: number;
    readonly loopId: string;
    readonly outcome: "woke" | "merged" | "deduped" | "pending" | "dropped" | "invalid";
  }): Promise<void> {
    await this.request<Record<string, unknown>>("reportOutcome", {
      sourceId: input.sourceId,
      key: input.key,
      at: input.at,
      loopId: input.loopId,
      outcome: input.outcome,
    });
  }

  private async unsubscribeEntry(entry: ClientSubscription): Promise<void> {
    if (entry.removed) return;
    entry.removed = true;
    const remoteId = entry.remoteSubscriptionId;
    entry.remoteSubscriptionId = undefined;
    this.subscriptions.delete(entry.localId);
    if (remoteId !== undefined) this.remoteToLocal.delete(remoteId);
    if (remoteId === undefined || !this.connected) return;
    try {
      await this.request<Record<string, unknown>>("unsubscribe", { subscriptionId: remoteId });
    } catch (error) {
      if (
        error instanceof WakeBusClientError &&
        (error.code === "not-subscribed" || error.code === "disconnected")
      ) {
        return;
      }
      throw error;
    }
  }

  private async subscribeRemote(entry: ClientSubscription): Promise<WakeBusSubscribeResult> {
    try {
      return await this.request<WakeBusSubscribeResult>(
        "subscribe",
        {
          instance: entry.location,
          ...(entry.cursor === undefined ? {} : { cursor: entry.cursor }),
        },
        { subscribeEntry: entry },
      );
    } catch (error) {
      if (
        error instanceof WakeBusClientError &&
        error.code === "exclusive-claimed" &&
        error.holder !== undefined
      ) {
        throw new WakeBusClientError(error.code, error.message, error.holder);
      }
      throw error;
    }
  }

  private request<T>(
    type: string,
    fields: Record<string, unknown>,
    options: { readonly timeoutMs?: number; readonly subscribeEntry?: ClientSubscription } = {},
  ): Promise<T> {
    const socket = this.socket;
    if (socket === undefined || socket.destroyed) {
      return Promise.reject(new WakeBusClientError("disconnected", "wake bus is not connected"));
    }
    this.requestSeq += 1;
    const id = `req-${String(this.requestSeq)}`;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pending.delete(id)) return;
        reject(new WakeBusClientError("timeout", `wake bus request ${type} timed out`));
      }, options.timeoutMs ?? WAKE_BUS_REQUEST_TIMEOUT_MS);
      timer.unref?.();
      this.pending.set(id, {
        resolve: (value) => resolve(value as T),
        reject,
        timer,
        ...(options.subscribeEntry === undefined ? {} : { subscribeEntry: options.subscribeEntry }),
      });
      try {
        this.sendFrame({ v: WAKE_BUS_PROTOCOL_VERSION, type, id, ...fields });
      } catch (error) {
        this.finishPendingError(id, new WakeBusClientError("disconnected", errorMessage(error)));
      }
    });
  }

  private finishPending(id: string, pending: PendingRequest, value: unknown): void {
    clearTimeout(pending.timer);
    this.pending.delete(id);
    pending.resolve(value);
  }

  private finishPendingError(id: string, error: Error): void {
    const pending = this.pending.get(id);
    if (pending === undefined) return;
    clearTimeout(pending.timer);
    this.pending.delete(id);
    pending.reject(error);
  }

  private rejectAllPending(error: Error): void {
    for (const [id, pending] of [...this.pending.entries()]) {
      clearTimeout(pending.timer);
      this.pending.delete(id);
      pending.reject(error);
    }
  }

  private async attemptConnect(): Promise<void> {
    if (this.connecting !== undefined) return await this.connecting;
    let promise: Promise<void>;
    promise = this.doConnect().finally(() => {
      if (this.connecting === promise) this.connecting = undefined;
    });
    this.connecting = promise;
    return await promise;
  }

  private async doConnect(): Promise<void> {
    let socket = await this.dialExisting();
    if (socket === undefined) {
      this.spawnDaemon();
      socket = await this.waitForDaemon();
    }
    this.attachSocket(socket);
    try {
      await this.sendHello();
    } catch (error) {
      if (this.socket === socket) this.socket = undefined;
      socket.destroy();
      throw error;
    }
  }

  private async dialExisting(): Promise<Socket | undefined> {
    return await new Promise<Socket | undefined>((resolve) => {
      const socket = createConnection(this.endpoint);
      let settled = false;
      const finish = (result: Socket | undefined): void => {
        if (settled) return;
        settled = true;
        socket.off("connect", onConnect);
        socket.off("error", onError);
        if (result === undefined) socket.destroy();
        resolve(result);
      };
      const onConnect = (): void => finish(socket);
      const onError = (): void => finish(undefined);
      socket.once("connect", onConnect);
      socket.once("error", onError);
    });
  }

  private async waitForDaemon(): Promise<Socket> {
    const deadline = this.now() + WAKE_BUS_START_TIMEOUT_MS;
    for (;;) {
      const socket = await this.dialExisting();
      if (socket !== undefined) return socket;
      if (this.stopping) throw new WakeBusClientError("disconnected", "wake bus client stopped");
      if (this.now() >= deadline) {
        throw new WakeBusClientError("timeout", "wake bus daemon did not start in time");
      }
      await delay(50);
    }
  }

  private spawnDaemon(): void {
    const launcher = fileURLToPath(new URL("./launch.mjs", import.meta.url));
    try {
      const child = spawn(
        process.execPath,
        [launcher, "--agent-dir", this.agentDir, "--protocol", String(WAKE_BUS_PROTOCOL_VERSION)],
        {
          detached: true,
          stdio: "ignore",
          windowsHide: true,
          env: process.env,
        },
      );
      child.on("error", (error) =>
        this.writeLog(`spawning wake bus daemon failed: ${errorMessage(error)}`),
      );
      child.unref();
    } catch (error) {
      this.writeLog(`spawning wake bus daemon failed: ${errorMessage(error)}`);
    }
  }

  private attachSocket(socket: Socket): void {
    this.socket = socket;
    this.buffer = Buffer.alloc(0);
    socket.setNoDelay(true);
    socket.on("data", (chunk: Buffer) => {
      if (this.socket === socket) this.onData(chunk);
    });
    socket.on("error", (error) => {
      this.writeLog(`socket error: ${errorMessage(error)}`);
      socket.destroy();
    });
    socket.on("close", () => {
      if (this.socket !== socket) return;
      this.socket = undefined;
      this.buffer = Buffer.alloc(0);
      this.stopHeartbeat();
      if (!this.stopping && this.modeValue === "connected")
        this.handleConnectionLost("connection closed");
    });
  }

  private async sendHello(): Promise<void> {
    const response = await this.request<Record<string, unknown>>("hello", {
      protocol: WAKE_BUS_PROTOCOL_VERSION,
      sessionId: this.sessionId,
      pid: this.pid,
      projectDir: this.projectDir,
    });
    if (response.type !== "welcome") {
      throw new WakeBusClientError("protocol-error", "daemon did not answer hello with welcome");
    }
    if (response.protocol !== WAKE_BUS_PROTOCOL_VERSION) {
      throw new WakeBusClientError(
        "protocol-error",
        `daemon speaks protocol ${String(response.protocol)}; this client speaks ${String(WAKE_BUS_PROTOCOL_VERSION)}`,
      );
    }
    if (isNonEmptyString(response.busId)) this.busId = response.busId;
  }

  private sendFrame(message: Record<string, unknown>): void {
    const socket = this.socket;
    if (socket === undefined || socket.destroyed) {
      throw new WakeBusClientError("disconnected", "wake bus is not connected");
    }
    socket.write(`${JSON.stringify(message)}\n`);
  }

  private onData(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    for (;;) {
      const newline = this.buffer.indexOf(0x0a);
      if (newline < 0) break;
      const frameBuffer = this.buffer.subarray(0, newline);
      this.buffer = this.buffer.subarray(newline + 1);
      if (frameBuffer.length > WAKE_BUS_MAX_FRAME_BYTES) {
        this.failConnection("frame exceeds the size limit");
        return;
      }
      const text = frameBuffer.toString("utf8").replace(/\r$/, "");
      this.handleFrame(text);
      if (this.socket === undefined) return;
    }
    if (this.buffer.length > WAKE_BUS_MAX_FRAME_BYTES) {
      this.failConnection("frame exceeds the size limit");
    }
  }

  private handleFrame(text: string): void {
    const parsed = parseBusFrame(text);
    if (!parsed.ok) {
      this.failConnection(parsed.reason);
      return;
    }
    this.dispatch(parsed.message);
  }

  private failConnection(reason: string): void {
    this.writeLog(`protocol error: ${reason}`);
    const socket = this.socket;
    this.rejectAllPending(new WakeBusClientError("protocol-error", reason));
    if (socket !== undefined) socket.destroy();
  }

  private dispatch(message: Record<string, unknown>): void {
    const type = typeof message.type === "string" ? message.type : "";
    const id = typeof message.id === "string" ? message.id : undefined;
    if (id !== undefined) {
      const pending = this.pending.get(id);
      if (pending !== undefined) {
        if (type === "error") {
          const code = readErrorCode(message.code);
          const text =
            typeof message.message === "string"
              ? message.message
              : `wake bus request failed (${code})`;
          this.finishPendingError(id, new WakeBusClientError(code, text, message.holder));
          return;
        }
        if (pending.subscribeEntry !== undefined) {
          if (type !== "subscribed") {
            this.finishPendingError(
              id,
              new WakeBusClientError("protocol-error", `unexpected ${type} response to subscribe`),
            );
            return;
          }
          try {
            const result = this.applySubscribeResult(pending.subscribeEntry, message);
            this.finishPending(id, pending, result);
          } catch (error) {
            const clientError =
              error instanceof WakeBusClientError
                ? error
                : new WakeBusClientError("protocol-error", errorMessage(error));
            this.finishPendingError(id, clientError);
          }
          return;
        }
        this.finishPending(id, pending, message);
        return;
      }
    }
    if (type === "event") {
      this.handleEvent(message);
      return;
    }
    if (type === "status") {
      this.handleStatus(message);
      return;
    }
    if (type === "pong") {
      this.lastPongAt = this.now();
      return;
    }
    if (type === "error") {
      const code = readErrorCode(message.code);
      const text =
        typeof message.message === "string" ? message.message : "wake bus protocol error";
      this.writeLog(`daemon error: ${code}: ${text}`);
      this.failConnection(text);
    }
  }

  private applySubscribeResult(
    entry: ClientSubscription,
    message: Record<string, unknown>,
  ): WakeBusSubscribeResult {
    if (!isWakeBusSubscribeResult(message)) {
      throw new WakeBusClientError("protocol-error", "subscribed response is malformed");
    }
    const result: WakeBusSubscribeResult = {
      subscriptionId: message.subscriptionId,
      instanceKey: message.instanceKey,
      epoch: message.epoch,
      headSeq: message.headSeq,
      baseline: message.baseline,
    };
    entry.instanceKey = result.instanceKey;
    entry.epoch = result.epoch;
    entry.remoteSubscriptionId = result.subscriptionId;
    if (result.baseline) {
      entry.cursor = { epoch: result.epoch, seq: result.headSeq };
    }
    this.remoteToLocal.set(result.subscriptionId, entry.localId);
    this.invoke(() => entry.handlers.onBaseline?.(result));
    return result;
  }

  private handleEvent(message: Record<string, unknown>): void {
    const remoteId = message.subscriptionId;
    if (!isNonEmptyString(remoteId)) return;
    const localId = this.remoteToLocal.get(remoteId);
    if (localId === undefined) return;
    const entry = this.subscriptions.get(localId);
    if (entry === undefined || entry.removed) return;
    const seq = message.seq;
    if (typeof seq !== "number" || !Number.isSafeInteger(seq) || seq < 0) return;
    const sourceId = message.sourceId;
    if (!isNonEmptyString(sourceId)) return;
    const event = message.event;
    if (typeof event !== "object" || event === null) return;
    const epoch = entry.epoch ?? "";
    if (entry.cursor !== undefined && entry.cursor.epoch === epoch && seq <= entry.cursor.seq) {
      return;
    }
    entry.cursor = { epoch, seq };
    const instanceKey =
      typeof message.instanceKey === "string" && message.instanceKey.length > 0
        ? message.instanceKey
        : (entry.instanceKey ?? "");
    const subscriptionEvent: WakeBusSubscriptionEvent = {
      subscriptionId: entry.localId,
      instanceKey,
      sourceId,
      epoch,
      seq,
      event: event as WakeEvent,
    };
    this.invoke(() => entry.handlers.onEvent(subscriptionEvent));
  }

  private handleStatus(message: Record<string, unknown>): void {
    const remoteId = message.subscriptionId;
    if (!isNonEmptyString(remoteId)) return;
    const localId = this.remoteToLocal.get(remoteId);
    if (localId === undefined) return;
    const entry = this.subscriptions.get(localId);
    if (entry === undefined || entry.removed) return;
    const kind = typeof message.kind === "string" ? message.kind : "";
    if (kind.length === 0) return;
    const statusEpoch = isNonEmptyString(message.epoch) ? message.epoch : undefined;
    if (kind === "reloaded" && statusEpoch !== undefined) {
      entry.epoch = statusEpoch;
      entry.cursor = { epoch: statusEpoch, seq: 0 };
    }
    const status: WakeBusSubscriptionStatus = {
      subscriptionId: entry.localId,
      instanceKey:
        typeof message.instanceKey === "string" && message.instanceKey.length > 0
          ? message.instanceKey
          : (entry.instanceKey ?? ""),
      kind,
      ...(typeof message.message === "string" ? { message: message.message } : {}),
      ...(statusEpoch === undefined ? {} : { epoch: statusEpoch }),
    };
    this.invoke(() => entry.handlers.onStatus?.(status));
  }

  private handleConnectionLost(reason: string): void {
    this.stopHeartbeat();
    this.rejectAllPending(new WakeBusClientError("disconnected", reason));
    this.remoteToLocal.clear();
    for (const entry of this.subscriptions.values()) {
      entry.remoteSubscriptionId = undefined;
    }
    this.setMode("reconnecting");
    this.invoke(() => this.callbacks?.onDisconnected?.(reason));
    this.scheduleFallback();
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (this.stopping || this.reconnectTimer !== undefined || this.modeValue === "connected")
      return;
    const exponent = Math.min(this.reconnectAttempts, 8);
    const waitMs = Math.min(WAKE_BUS_RECONNECT_MIN_MS * 2 ** exponent, WAKE_BUS_RECONNECT_MAX_MS);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      void this.attemptReconnect();
    }, waitMs);
    this.reconnectTimer.unref?.();
  }

  private async attemptReconnect(): Promise<void> {
    if (this.stopping || this.modeValue === "connected") return;
    try {
      await this.attemptConnect();
      this.clearFallbackTimer();
      this.reconnectAttempts = 0;
      this.fallbackNotified = false;
      this.setMode("connected");
      this.startHeartbeat();
      await this.resubscribeAll();
      this.invoke(() => this.callbacks?.onConnected?.(true));
    } catch (error) {
      this.writeLog(`reconnect failed: ${errorMessage(error)}`);
      this.reconnectAttempts += 1;
      this.scheduleReconnect();
    }
  }

  private async resubscribeAll(): Promise<void> {
    for (const entry of [...this.subscriptions.values()]) {
      if (entry.removed || this.modeValue !== "connected") continue;
      try {
        await this.subscribeRemote(entry);
      } catch (error) {
        entry.remoteSubscriptionId = undefined;
        if (this.modeValue !== "connected") break;
        const clientError =
          error instanceof WakeBusClientError
            ? error
            : new WakeBusClientError("internal-error", errorMessage(error));
        this.writeLog(
          `resubscribe failed for ${entry.instanceKey ?? entry.localId}: ${clientError.message}`,
        );
        const status: WakeBusSubscriptionStatus = {
          subscriptionId: entry.localId,
          instanceKey: entry.instanceKey ?? "",
          kind: "subscribe-failed",
          message: `${clientError.code}: ${clientError.message}`,
          code: clientError.code,
          ...(clientError.holder === undefined
            ? {}
            : { holder: clientError.holder as WakeBusClaimHolder }),
        };
        this.invoke(() => entry.handlers.onStatus?.(status));
      }
    }
  }

  private scheduleFallback(): void {
    if (this.stopping || this.fallbackTimer !== undefined || this.modeValue === "connected") return;
    this.fallbackTimer = setTimeout(() => {
      this.fallbackTimer = undefined;
      if (this.stopping || this.modeValue === "connected" || this.fallbackNotified) return;
      this.fallbackNotified = true;
      this.setMode("fallback");
      this.invoke(() => this.callbacks?.onFallback?.());
    }, WAKE_BUS_FALLBACK_AFTER_MS);
    this.fallbackTimer.unref?.();
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.lastPongAt = this.now();
    this.pingTimer = setInterval(() => {
      if (this.modeValue !== "connected" || this.socket === undefined) return;
      if (this.now() - this.lastPongAt > WAKE_BUS_PING_INTERVAL_MS * WAKE_BUS_MAX_MISSED_PONGS) {
        this.writeLog("heartbeat missed; reconnecting");
        this.socket.destroy();
        return;
      }
      try {
        this.sendFrame({ v: WAKE_BUS_PROTOCOL_VERSION, type: "ping" });
      } catch (error) {
        this.writeLog(`ping failed: ${errorMessage(error)}`);
        this.socket?.destroy();
      }
    }, WAKE_BUS_PING_INTERVAL_MS);
    this.pingTimer.unref?.();
  }

  private stopHeartbeat(): void {
    if (this.pingTimer !== undefined) {
      clearInterval(this.pingTimer);
      this.pingTimer = undefined;
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== undefined) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
  }

  private clearFallbackTimer(): void {
    if (this.fallbackTimer !== undefined) {
      clearTimeout(this.fallbackTimer);
      this.fallbackTimer = undefined;
    }
  }

  private setMode(mode: WakeBusClientMode): void {
    if (this.modeValue === mode) return;
    this.modeValue = mode;
    this.invoke(() => this.callbacks?.onStateChange?.(mode));
  }

  private invoke(fn: () => void): void {
    try {
      fn();
    } catch (error) {
      this.writeLog(`callback failed: ${errorMessage(error)}`);
    }
  }

  private writeLog(message: string): void {
    if (this.logHook !== undefined) {
      this.invoke(() => this.logHook?.(`wake bus client: ${message}`));
      return;
    }
  }
}
