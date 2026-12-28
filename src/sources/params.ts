/**
 * Per-loop wake-source params (ADR-0059): JSON validation, canonical
 * serialization (keys sorted recursively, no whitespace) and the instance
 * identity helpers shared by state paths, presence files and the runtime watch
 * table.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { createHash } from "node:crypto";

/** Longest canonical JSON, in UTF-8 bytes, one loop's params may serialize to. */
export const WAKE_SOURCE_PARAMS_MAX_BYTES = 4096;

/** One validated params object, keys sorted recursively. */
export type WakeParams = Readonly<Record<string, unknown>>;

/** Result of validating one params value. */
export type WakeParamsResult =
  | { readonly ok: true; readonly params: Record<string, unknown> }
  | { readonly ok: false; readonly reason: string };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function pathFor(parent: string, key: string | number): string {
  if (typeof key === "number") return `${parent}[${String(key)}]`;
  if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key)) return `${parent}.${key}`;
  return `${parent}[${JSON.stringify(key)}]`;
}

function nonJsonReason(path: string, value: unknown): string {
  if (value === undefined) return `${path} is undefined; use only JSON values`;
  if (typeof value === "bigint") return `${path} is a bigint; use a string or a number`;
  if (typeof value === "function") return `${path} is a function; use only JSON values`;
  if (typeof value === "symbol") return `${path} is a symbol; use only JSON values`;
  if (typeof value === "number" && !Number.isFinite(value)) {
    return `${path} is not a finite number; use only JSON values`;
  }
  if (typeof value === "object" && value !== null) {
    const name = (value as { constructor?: { name?: unknown } }).constructor?.name;
    if (typeof name === "string" && name.length > 0 && name !== "Object") {
      return `${path} is a ${name}; use only plain JSON objects, arrays and scalars`;
    }
  }
  return `${path} is not a JSON value`;
}

function canonicalValue(value: unknown, path: string, seen: Set<object>): unknown {
  if (value === null) return null;
  const kind = typeof value;
  if (kind === "string" || kind === "boolean") return value;
  if (kind === "number") {
    if (!Number.isFinite(value)) throw new Error(nonJsonReason(path, value));
    return value === 0 ? 0 : value;
  }
  if (kind !== "object") throw new Error(nonJsonReason(path, value));
  const object = value as object;
  if (seen.has(object)) throw new Error(`${path} is a circular reference`);
  seen.add(object);
  try {
    if (Array.isArray(value)) {
      return value.map((entry, index) => canonicalValue(entry, pathFor(path, index), seen));
    }
    if (!isPlainObject(value)) throw new Error(nonJsonReason(path, value));
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      sorted[key] = canonicalValue(value[key], pathFor(path, key), seen);
    }
    return sorted;
  } finally {
    seen.delete(object);
  }
}

/**
 * Validate one params value as a plain JSON object and return a canonical clone:
 * object keys sorted recursively, arrays kept in order, no whitespace, `-0`
 * normalized to `0`. Top-level null, arrays and scalars are refused.
 */
export function normalizeWakeParams(value: unknown): WakeParamsResult {
  if (!isPlainObject(value)) {
    return {
      ok: false,
      reason: 'params must be a JSON object, for example {"repo":"owner/name"}',
    };
  }
  let canonical: Record<string, unknown>;
  try {
    canonical = canonicalValue(value, "params", new Set()) as Record<string, unknown>;
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
  const text = JSON.stringify(canonical);
  const bytes = Buffer.byteLength(text, "utf8");
  if (bytes > WAKE_SOURCE_PARAMS_MAX_BYTES) {
    return {
      ok: false,
      reason: `params JSON is ${String(bytes)} bytes; the limit is ${String(WAKE_SOURCE_PARAMS_MAX_BYTES)} bytes`,
    };
  }
  return { ok: true, params: JSON.parse(text) as Record<string, unknown> };
}

/** Canonical JSON of valid params; throws when the value is not a JSON object. */
export function canonicalWakeParams(params: Readonly<Record<string, unknown>>): string {
  const result = normalizeWakeParams(params);
  if (!result.ok) throw new TypeError(result.reason);
  return JSON.stringify(result.params);
}

/** Deeply freeze a normalized params object for one source instance's `ctx.params`. */
export function freezeWakeParams(params: Readonly<Record<string, unknown>>): WakeParams {
  const result = normalizeWakeParams(params);
  if (!result.ok) throw new TypeError(result.reason);
  const freeze = (value: unknown): unknown => {
    if (typeof value === "object" && value !== null) {
      for (const child of Object.values(value)) freeze(child);
      Object.freeze(value);
    }
    return value;
  };
  return freeze(result.params) as Record<string, unknown>;
}

/** Lowercase hex SHA-256 of the canonical params JSON, used for file-name suffixes. */
export function wakeParamsHash(canonicalParams: string): string {
  return createHash("sha256").update(canonicalParams, "utf8").digest("hex");
}

/**
 * Key of one source instance in the per-session watch table. No params keeps the
 * bare source id (the pre-ADR-0059 key); params instances carry the canonical
 * JSON after a NUL separator.
 */
export function wakeInstanceKey(sourceId: string, canonicalParams?: string): string {
  return canonicalParams === undefined ? sourceId : `${sourceId}\u0000${canonicalParams}`;
}

/** Readable label for one instance: bare source id, or source id plus canonical params. */
export function wakeInstanceLabel(sourceId: string, canonicalParams?: string): string {
  return canonicalParams === undefined ? sourceId : `${sourceId} ${canonicalParams}`;
}
