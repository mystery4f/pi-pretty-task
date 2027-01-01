/**
 * The wake-source contract (ADR-0056): a `.ts` module exports one factory
 * `(ctx) => ({ id, describe?, watch(emit, signal?), stop() })`. A source may import
 * third-party packages declared in the `package.json` beside its `sources/`
 * directory. The factory holds no side effects; all I/O happens inside
 * `watch()`, so a reload can load and validate the new source before stopping
 * the old one.
 * The loader calls a file's factory once at discovery (with the fixed params
 * from `<stem>.params.json` beside the source when present, else
 * `ctx.params === undefined`) and again for each distinct canonical effective
 * params set a loop listens with (ADR-0059, ADR-0065); every instance gets its
 * own `ctx`, watch and state.
 *
 * Everything here is pure: shape checks and the key cleaning that
 * keeps an external key from carrying control characters into the wake text.
 *
 * A user or project source may also carry a sibling `<stem>.autostart.json`
 * declaring when a fresh session should create and arm an event loop on that
 * source; it is pure data read beside the source, outside the trust hash, and an
 * invalid one never skips the source (ADR-0070).
 * A source may also implement `autostartWhen(context)` to add a code-defined
 * condition to that declaration (ADR-0071).
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

/** Contract version this extension speaks; a source targeting a newer one is refused. */
export const WAKE_SOURCE_API_VERSION = 1;

/** The only file extension a discovered wake source may carry. */
export const WAKE_SOURCE_EXTENSION = ".ts";

/** Longest key the dedupe window and the wake text carry. */
export const WAKE_EVENT_KEY_MAX_LENGTH = 128;

/** Longest serialized payload preview carried on one wake event. */
export const WAKE_PAYLOAD_MAX_CHARS = 2000;

/** Longest combined payload text across the blocks shown in one merged wake. */
export const WAKE_PAYLOAD_COMBINED_MAX_CHARS = 6000;

/** Longest serialized text returned by a wake source's fetchDetail(key). */
export const WAKE_DETAIL_MAX_CHARS = 12000;

/** Marker appended when serialized wake text is cut at its bound. */
export const WAKE_TRUNCATED_MARKER = "\n[truncated]";

/** Where a source came from; lower number wins when two sources share an id. */
export type WakeSourceLayer = "builtin" | "user" | "project";

/** One thing a wake source reports: an identity key and when it happened. */
export interface WakeEvent {
  readonly key: string;
  readonly at: number;
  /** Bounded serialized preview when the source supplied one; never part of the dedupe key. */
  readonly payload?: string;
  /** True when payload was cut at its bound. */
  readonly payloadTruncated?: boolean;
}

/** What a source passes to `emit`: `at` may be left out and defaults to now. */
export interface WakeEventInput {
  readonly key: string;
  readonly at?: number;
  /** Optional external content preview; strings are kept as-is, other values become pretty JSON. */
  readonly payload?: unknown;
}

/** Emit callback handed to a source's `watch(emit)`. */
export type WakeEmit = (event: WakeEventInput) => void;

/** Consumer of cleaned events, bound by the runtime when a loop starts listening. */
export type WakeEventSink = (event: WakeEvent) => void;

/** The source's own persisted cursor, isolated per `(sessionId, sourceId)` and, with params, canonical params (ADR-0059). */
export interface WakeSourceState {
  get(): unknown;
  set(value: unknown): void;
}

/**
 * The one door a wake source gets from the plugin. Adding members is a
 * compatible change; removing or changing one bumps {@link WAKE_SOURCE_API_VERSION}.
 */
export interface WakeSourceContext {
  readonly apiVersion: number;
  now(): number;
  log(message: string): void;
  notify(message: string): void;
  poll(intervalMs: number, tick: () => void | Promise<void>): void;
  readonly dir: string;
  readonly state: WakeSourceState;
  /**
   * Effective params for this instance: `<stem>.params.json` beside the source
   * supplies fixed defaults, shallow-merged with the loop's own params (loop
   * keys win; nested values are replaced whole; ADR-0065). Canonical and deeply
   * frozen; `undefined` only when neither a config file nor the loop supplies
   * params. The config is data only and WAKE_SOURCE_API_VERSION stays 1. Never
   * put credentials here: params travel through the loop record, presence
   * files, instance labels and the panel; use env vars or a credentials file
   * beside the source via `ctx.dir`.
   */
  readonly params?: Readonly<Record<string, unknown>>;
}

/**
 * Context passed to a source's `autostartWhen` (ADR-0071): only the session
 * directory. The source's own directory, fixed params and time come from the
 * factory `ctx` closure.
 */
export interface WakeSourceAutostartContext {
  readonly cwd: string;
}

/** What the factory returns; validated before the source is ever started. */
export interface WakeSource {
  readonly id: string;
  readonly describe?: string;
  /**
   * True when the source wants only one session listening at a time (fixed port,
   * external single-session limit, local device/file lock). Informational only:
   * the panel and listen/test paths surface a notice, never block.
   */
  readonly exclusive?: boolean;
  /** Version the source was written against; newer than this plugin supports is refused. */
  readonly apiVersion?: number;
  /**
   * Aborted by the plugin when this watch stops; use it to cancel in-flight work.
   * The source must still implement an idempotent `stop()`.
   */
  watch(emit: WakeEmit, signal?: AbortSignal): void | Promise<void>;
  stop(): void | Promise<void>;
  /** Optional lookup returning the full detail for one key, sync or async. */
  fetchDetail?(key: string): unknown | Promise<unknown>;
  /**
   * Optional extra autostart condition (ADR-0071): called by the host only on
   * `attach` and `reload`, only when a valid `.autostart.json` exists, on the
   * base source object (not a params instance). Returns true/false or a Promise
   * of one; any non-boolean is unmet. Throw to give a reason: the message goes
   * to the log and `wake_sources.autostart.problem`. Not called during
   * discovery/loading; host waits at most 3 seconds.
   */
  autostartWhen?(context: WakeSourceAutostartContext): boolean | Promise<boolean>;
}

/** The module shape a `.ts` file (or a reserved built-in) must expose. */
export interface WakeSourceModule {
  readonly default?: unknown;
  readonly apiVersion?: unknown;
}

/** Result of validating the factory's return value. */
export type SourceShapeCheck =
  | { readonly ok: true; readonly source: WakeSource }
  | { readonly ok: false; readonly reason: string };

function stripControlCharacters(input: string): string {
  let out = "";
  for (const char of input) {
    const code = char.codePointAt(0) ?? 0;
    const control = code < 0x20 || code === 0x7f || (code >= 0x80 && code <= 0x9f);
    if (!control) out += char;
  }
  return out;
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Whether a value behaves like a promise or thenable. */
export function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  if ((typeof value !== "object" && typeof value !== "function") || value === null) return false;
  return typeof (value as { then?: unknown }).then === "function";
}

/** Serialize one payload preview: strings as-is, other values as indented JSON. */
export function serializeWakePayload(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (value === undefined) return undefined;
  return JSON.stringify(value, null, 2);
}

/** Bound text by Unicode code points, appending the truncation marker when cut. */
export function boundWakePayload(
  text: string,
  maxChars: number,
): { readonly text: string; readonly truncated: boolean } {
  const chars = Array.from(text);
  if (chars.length <= maxChars) return { text, truncated: false };
  if (maxChars <= 0) return { text: "", truncated: true };
  const marker = Array.from(WAKE_TRUNCATED_MARKER);
  if (maxChars <= marker.length) {
    return { text: marker.slice(0, maxChars).join(""), truncated: true };
  }
  return {
    text: `${chars.slice(0, maxChars - marker.length).join("")}${WAKE_TRUNCATED_MARKER}`,
    truncated: true,
  };
}
/**
 * Make an external key safe for the wake text: must be a string, control
 * characters and line breaks are removed, and the result is capped at 128
 * characters. An empty or non-string key answers `undefined` and is dropped.
 */
export function sanitizeWakeKey(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const cleaned = stripControlCharacters(value).trim();
  if (cleaned.length === 0) return undefined;
  const bounded = Array.from(cleaned).slice(0, WAKE_EVENT_KEY_MAX_LENGTH).join("");
  return bounded.length === 0 ? undefined : bounded;
}

/**
 * Clean one `emit` argument. Invalid keys and non-finite explicit timestamps
 * drop the event; a missing `at` defaults to `now`.
 */
export function normalizeWakeEvent(input: unknown, now: number): WakeEvent | undefined {
  if (!isRecord(input)) return undefined;
  const key = sanitizeWakeKey(input.key);
  if (key === undefined) return undefined;
  let at = now;
  if (input.at !== undefined) {
    if (typeof input.at !== "number" || !Number.isFinite(input.at)) return undefined;
    at = input.at;
  }
  if (input.payload === undefined) return { key, at };
  let serialized: string | undefined;
  try {
    serialized = serializeWakePayload(input.payload);
  } catch {
    return { key, at };
  }
  if (serialized === undefined) return { key, at };
  const bounded = boundWakePayload(serialized, WAKE_PAYLOAD_MAX_CHARS);
  if (!bounded.truncated) return { key, at, payload: bounded.text };
  return { key, at, payload: bounded.text, payloadTruncated: true };
}

/** Why an `apiVersion` field is unusable, or `undefined` when it is fine. */
export function checkSourceApiVersion(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    return "apiVersion must be a positive whole number";
  }
  if (value > WAKE_SOURCE_API_VERSION) {
    return `source targets apiVersion ${value}, but this plugin supports up to ${WAKE_SOURCE_API_VERSION}`;
  }
  return undefined;
}

/**
 * Check the factory's return value against the wake-source shape. A promise or
 * any other thenable is refused: the factory must be synchronous and free of I/O.
 */
export function checkSourceShape(value: unknown): SourceShapeCheck {
  if (isPromiseLike(value)) {
    return {
      ok: false,
      reason: "factory must return the source synchronously; start async work in watch()",
    };
  }
  if (!isRecord(value)) {
    return { ok: false, reason: "factory must return an object with id, watch and stop" };
  }
  if (typeof value.id !== "string" || value.id.trim().length === 0) {
    return { ok: false, reason: "source id must be a non-empty string" };
  }
  if (value.describe !== undefined && typeof value.describe !== "string") {
    return { ok: false, reason: "source describe must be a string when present" };
  }
  if (value.exclusive !== undefined && typeof value.exclusive !== "boolean") {
    return { ok: false, reason: "source exclusive must be a boolean when present" };
  }
  if (typeof value.watch !== "function") {
    return { ok: false, reason: "source must define watch(emit)" };
  }
  if (typeof value.stop !== "function") {
    return { ok: false, reason: "source must define stop()" };
  }
  if (value.fetchDetail !== undefined && typeof value.fetchDetail !== "function") {
    return { ok: false, reason: "source fetchDetail must be a function when present" };
  }
  if (value.autostartWhen !== undefined && typeof value.autostartWhen !== "function") {
    return { ok: false, reason: "source autostartWhen must be a function when present" };
  }
  const versionProblem = checkSourceApiVersion(value.apiVersion);
  if (versionProblem !== undefined) return { ok: false, reason: versionProblem };
  return { ok: true, source: value as unknown as WakeSource };
}
