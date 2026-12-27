/**
 * The wake-source contract (ADR-0056): a zero-import `.mjs` module exports one
 * factory `(ctx) => ({ id, describe?, watch(emit), stop() })`. The factory holds
 * no side effects; all I/O happens inside `watch()`, so a reload can load and
 * validate the new source before stopping the old one.
 *
 * Everything here is pure: text checks, shape checks and the key cleaning that
 * keeps an external key from carrying control characters into the wake text.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

/** Contract version this extension speaks; a source targeting a newer one is refused. */
export const WAKE_SOURCE_API_VERSION = 1;

/** The only file extension a discovered wake source may carry. */
export const WAKE_SOURCE_EXTENSION = ".mjs";

/** Longest key the dedupe window and the wake text carry. */
export const WAKE_EVENT_KEY_MAX_LENGTH = 128;

/** Where a source came from; lower number wins when two sources share an id. */
export type WakeSourceLayer = "builtin" | "user" | "project";

/** One thing a wake source reports: an identity key and when it happened. */
export interface WakeEvent {
  readonly key: string;
  readonly at: number;
}

/** What a source passes to `emit`: `at` may be left out and defaults to now. */
export interface WakeEventInput {
  readonly key: string;
  readonly at?: number;
}

/** Emit callback handed to a source's `watch(emit)`. */
export type WakeEmit = (event: WakeEventInput) => void;

/** Consumer of cleaned events, bound by the runtime when a loop starts listening. */
export type WakeEventSink = (event: WakeEvent) => void;

/** The source's own persisted cursor, isolated per `(sessionId, sourceId)`. */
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
}

/** What the factory returns; validated before the source is ever started. */
export interface WakeSource {
  readonly id: string;
  readonly describe?: string;
  /** Version the source was written against; newer than this plugin supports is refused. */
  readonly apiVersion?: number;
  watch(emit: WakeEmit): void | Promise<void>;
  stop(): void | Promise<void>;
}

/** The module shape a `.mjs` file (or a reserved built-in) must expose. */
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
  return { key, at };
}

/**
 * Blank out comments and string literals so a source scan only sees code, not
 * the word `import` inside a message or a comment.
 */
function stripCommentsAndStrings(source: string): string {
  let out = "";
  let index = 0;
  while (index < source.length) {
    const char = source[index];
    const next = source[index + 1];
    if (char === "/" && next === "/") {
      while (index < source.length && source[index] !== "\n") index += 1;
      out += " ";
      continue;
    }
    if (char === "/" && next === "*") {
      index += 2;
      while (index < source.length && !(source[index] === "*" && source[index + 1] === "/")) {
        index += 1;
      }
      index += 2;
      out += " ";
      continue;
    }
    if (char === '"' || char === "'" || char === "`") {
      const quote = char;
      index += 1;
      while (index < source.length && source[index] !== quote) {
        if (source[index] === "\\") index += 1;
        index += 1;
      }
      index += 1;
      out += '""';
      continue;
    }
    out += char ?? "";
    index += 1;
  }
  return out;
}

/**
 * Why a source file is not zero-import, or `undefined` when it is. An `import`
 * declaration, dynamic `import(...)`, `require(...)` or re-export all count as
 * bringing in another module, which the zero-import contract forbids.
 */
export function validateZeroImportSource(sourceText: string): string | undefined {
  const code = stripCommentsAndStrings(sourceText);
  if (/(^|[^A-Za-z0-9_$.])import\b/.test(code)) {
    return "wake sources must be zero-import .mjs files (found import)";
  }
  if (/(^|[^A-Za-z0-9_$.])require\s*\(/.test(code)) {
    return "wake sources must be zero-import .mjs files (found require)";
  }
  if (/(^|[^A-Za-z0-9_$.])export\b[^;]*\bfrom\b/.test(code)) {
    return "wake sources must be zero-import .mjs files (found export-from)";
  }
  return undefined;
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
  if (typeof value.watch !== "function") {
    return { ok: false, reason: "source must define watch(emit)" };
  }
  if (typeof value.stop !== "function") {
    return { ok: false, reason: "source must define stop()" };
  }
  const versionProblem = checkSourceApiVersion(value.apiVersion);
  if (versionProblem !== undefined) return { ok: false, reason: versionProblem };
  return { ok: true, source: value as unknown as WakeSource };
}
