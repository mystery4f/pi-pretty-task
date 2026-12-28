/**
 * Machine-wide wake source bus protocol (ADR-0064): versioned JSON frames over
 * a local stream, canonical instance identities and bounded size constants
 * shared by the daemon and every client.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import type { WakeEvent } from "../contract.js";
import { canonicalWakeParams, normalizeWakeParams } from "../params.js";

export const WAKE_BUS_PROTOCOL_VERSION = 1;
export const WAKE_BUS_START_TIMEOUT_MS = 5_000;
export const WAKE_BUS_IDLE_EXIT_MS = 30_000;
export const WAKE_BUS_RECONNECT_MIN_MS = 200;
export const WAKE_BUS_RECONNECT_MAX_MS = 5_000;
export const WAKE_BUS_FALLBACK_AFTER_MS = 30_000;
export const WAKE_BUS_MAX_FRAME_BYTES = 65_536;
export const WAKE_BUS_MAX_PENDING_WRITE_BYTES = 1_048_576;
export const WAKE_BUS_REPLAY_LIMIT = 200;
export const WAKE_BUS_REPLAY_MAX_BYTES = 1_048_576;
export const WAKE_BUS_PING_INTERVAL_MS = 10_000;
export const WAKE_BUS_MAX_MISSED_PONGS = 3;
export const WAKE_BUS_REQUEST_TIMEOUT_MS = 10_000;
export const WAKE_BUS_METADATA_FILE = "bus-v1.json";
export const WAKE_BUS_SOCKET_FILE = "bus-v1.sock";
export const WAKE_BUS_LOG_FILE = "bus.log";
export const WAKE_BUS_STATE_DIRECTORY = "state";

export type WakeBusLayer = "user" | "project";

export interface WakeBusInstanceRef {
  readonly layer: WakeBusLayer;
  readonly projectRoot?: string;
  readonly file: string;
  readonly sourceId: string;
  readonly params?: Record<string, unknown>;
}

export interface CanonicalWakeBusInstance extends WakeBusInstanceRef {
  readonly instanceKey: string;
  readonly canonicalParams?: string;
}

export interface WakeBusCursor {
  readonly epoch: string;
  readonly seq: number;
}

export type WakeBusErrorCode =
  | "invalid-request"
  | "protocol-error"
  | "cross-project"
  | "source-trust"
  | "load-failed"
  | "exclusive-claimed"
  | "not-subscribed"
  | "disconnected"
  | "timeout"
  | "internal-error";

export type WakeBusInstanceResult =
  | { readonly ok: true; readonly instance: CanonicalWakeBusInstance }
  | { readonly ok: false; readonly code: WakeBusErrorCode; readonly reason: string };

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function realpathOrUndefined(path: string): string | undefined {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

/**
 * Validate and canonicalize one source instance ref. Paths become real paths so
 * every session on the machine produces the same instance key; params become
 * normalized JSON (`canonicalWakeParams`).
 */
export function canonicalizeBusInstance(
  raw: unknown,
  options: { readonly expectedProjectRoot?: string } = {},
): WakeBusInstanceResult {
  if (!isPlainRecord(raw)) {
    return { ok: false, code: "invalid-request", reason: "instance must be an object" };
  }
  const layer = raw.layer;
  if (layer !== "user" && layer !== "project") {
    return {
      ok: false,
      code: "invalid-request",
      reason: 'instance.layer must be "user" or "project"',
    };
  }
  const file = raw.file;
  if (!nonEmptyString(file) || !isAbsolute(file)) {
    return { ok: false, code: "invalid-request", reason: "instance.file must be an absolute path" };
  }
  const sourceId = raw.sourceId;
  if (!nonEmptyString(sourceId) || sourceId.length > 200 || hasControlChar(sourceId)) {
    return {
      ok: false,
      code: "invalid-request",
      reason: "instance.sourceId must be a non-empty name",
    };
  }
  let projectRoot: string | undefined;
  if (layer === "project") {
    const rawRoot = raw.projectRoot;
    if (!nonEmptyString(rawRoot) || !isAbsolute(rawRoot)) {
      return {
        ok: false,
        code: "invalid-request",
        reason: "a project source instance needs an absolute projectRoot",
      };
    }
    const expected = options.expectedProjectRoot;
    const realRoot = realpathOrUndefined(rawRoot);
    if (realRoot === undefined) {
      return { ok: false, code: "invalid-request", reason: "instance.projectRoot does not exist" };
    }
    if (expected !== undefined && realRoot !== expected) {
      return {
        ok: false,
        code: "cross-project",
        reason: "instance.projectRoot does not belong to this session's project",
      };
    }
    projectRoot = realRoot;
  }
  const realFile = realpathOrUndefined(resolve(file));
  if (realFile === undefined) {
    return { ok: false, code: "invalid-request", reason: "instance.file does not exist" };
  }
  let params: Record<string, unknown> | undefined;
  let canonicalParams: string | undefined;
  if (raw.params !== undefined) {
    const normalized = normalizeWakeParams(raw.params);
    if (!normalized.ok) {
      return {
        ok: false,
        code: "invalid-request",
        reason: `instance.params: ${normalized.reason}`,
      };
    }
    params = normalized.params;
    canonicalParams = canonicalWakeParams(params);
  }
  const keyMaterial = JSON.stringify([
    layer,
    projectRoot ?? null,
    realFile,
    sourceId,
    canonicalParams ?? null,
  ]);
  const instanceKey = createHash("sha256").update(keyMaterial, "utf8").digest("hex");
  return {
    ok: true,
    instance: {
      layer,
      ...(projectRoot === undefined ? {} : { projectRoot }),
      file: realFile,
      sourceId,
      ...(params === undefined ? {} : { params }),
      instanceKey,
      ...(canonicalParams === undefined ? {} : { canonicalParams }),
    },
  };
}

export function decodeBusCursor(value: unknown): WakeBusCursor | undefined {
  if (!isPlainRecord(value)) return undefined;
  const { epoch, seq } = value;
  if (typeof epoch !== "string" || epoch.length === 0) return undefined;
  if (typeof seq !== "number" || !Number.isSafeInteger(seq) || seq < 0) return undefined;
  return { epoch, seq };
}

export function cursorFrom(value: unknown): WakeBusCursor | undefined {
  return decodeBusCursor(value);
}

export function encodeBusFrame(message: unknown): string {
  return `${JSON.stringify(message)}\n`;
}

export type BusFrameParse =
  | { readonly ok: true; readonly message: Record<string, unknown> }
  | { readonly ok: false; readonly reason: string };

export function parseBusFrame(text: string): BusFrameParse {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, reason: "frame is not valid JSON" };
  }
  if (!isPlainRecord(raw)) return { ok: false, reason: "frame must be a JSON object" };
  if (raw.v !== WAKE_BUS_PROTOCOL_VERSION) {
    return {
      ok: false,
      reason: `unsupported protocol version ${String(raw.v)}; this process speaks v${String(WAKE_BUS_PROTOCOL_VERSION)}`,
    };
  }
  if (typeof raw.type !== "string" || raw.type.length === 0) {
    return { ok: false, reason: "frame.type must be a non-empty string" };
  }
  return { ok: true, message: raw };
}

export interface BusEventPayload {
  readonly seq: number;
  readonly event: WakeEvent;
}

export interface WakeBusClaimHolder {
  readonly sessionId: string;
  readonly pid?: number;
}

export interface WakeBusStatusSnapshot {
  readonly instanceKey: string;
  readonly sourceId: string;
  readonly layer: WakeBusLayer;
  readonly projectRoot?: string;
  readonly file: string;
  readonly canonicalParams?: string;
  readonly subscribers: number;
  readonly epoch: string;
  readonly headSeq: number;
  readonly exclusive: boolean;
  readonly claim?: WakeBusClaimHolder;
  readonly lastEventAt?: number;
  readonly lastError?: string;
}

export interface WakeBusSubscribeResult {
  readonly subscriptionId: string;
  readonly instanceKey: string;
  readonly epoch: string;
  readonly headSeq: number;
  readonly baseline: boolean;
}

export interface WakeBusStatusMessage {
  readonly subscriptionId?: string;
  readonly instanceKey: string;
  readonly kind: string;
  readonly message?: string;
  readonly epoch?: string;
}

export interface WakeBusDetailResult {
  readonly text: string;
  readonly truncated: boolean;
}

function hasControlChar(value: string): boolean {
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code <= 0x1f) return true;
  }
  return false;
}
export class WakeBusClientError extends Error {
  readonly code: WakeBusErrorCode;
  readonly holder: unknown;

  constructor(code: WakeBusErrorCode, message: string, holder?: unknown) {
    super(message);
    this.name = "WakeBusClientError";
    this.code = code;
    this.holder = holder;
  }
}
