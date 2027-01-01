/**
 * Source autostart declaration (ADR-0070): a `<stem>.autostart.json` sidecar
 * beside a user or project wake source says when a fresh session should create
 * and arm an event loop on that source. The file is pure data — strict JSON, not
 * part of a project source's trust hash, readable without trust — and an invalid
 * declaration never skips the source: it is carried as an invalid reason so the
 * listing and the log can show it while the source itself keeps loading.
 *
 * The loader only parses the declaration; the runtime evaluates its `when`
 * condition on session attach and after a source reload (ADR-0070).
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { stat } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";

import { WAKE_SOURCE_EXTENSION } from "./contract.js";
import { normalizeWakeParams } from "./params.js";

/** Suffix of a source's autostart declaration file, next to its `.ts` file. */
export const WAKE_AUTOSTART_CONFIG_SUFFIX = ".autostart.json";

/**
 * A declaration's `when` clause: pure-data predicates, both optional. `env`
 * holds when the name is set to a non-empty value in the session process;
 * `path` holds when a path (`stat`-able) exists, a relative one resolved against
 * the session directory. Both present means both must hold; absent means always.
 */
export interface WakeAutostartCondition {
  readonly env?: string;
  readonly path?: string;
}

/**
 * The gate a declaration may pass into the created event loop, shaped like the
 * tool's `guard` option. Only its container is checked while parsing; the loop
 * creation path validates the rest, so an unusable gate surfaces as a documented
 * autostart failure (a `problem`, never a thrown attach/reload).
 */
export interface WakeAutostartGuard {
  readonly path?: string;
  readonly command?: string;
  readonly notifyExitCodes?: readonly number[];
  readonly timeoutSeconds?: number;
}

/** The `loop` half of a declaration: the subset of `pretty_task_loop_create_event` fields. */
export interface WakeAutostartLoop {
  readonly prompt: string;
  readonly name?: string;
  /** Loop instance selector, validated by `normalizeWakeParams` (ADR-0059, ADR-0065). */
  readonly params?: Record<string, unknown>;
  readonly guard?: WakeAutostartGuard;
  readonly maxFires?: number;
  readonly expiresIn?: string;
}

/** One parsed and validated declaration; `file` is the sidecar's absolute path. */
export interface WakeAutostartDeclaration {
  readonly file: string;
  readonly when?: WakeAutostartCondition;
  readonly loop: WakeAutostartLoop;
}

export type WakeAutostartConfigResult =
  | { readonly ok: true; readonly declaration?: WakeAutostartDeclaration }
  | { readonly ok: false; readonly reason: string };

/**
 * What a loaded source carries about its declaration. A valid declaration keeps
 * the parsed value; an invalid one keeps only the reason (and the file it came
 * from) so the source still loads and the listing can report the problem.
 */
export interface WakeAutostartEntry {
  readonly file: string;
  readonly declaration?: WakeAutostartDeclaration;
  readonly reason?: string;
}

/** The runtime result of evaluating one declaration for this session. */
export interface WakeAutostartRuntime {
  readonly met: boolean;
  readonly loopId?: string;
  readonly problem?: string;
}

/** The `autostart` field a `wake_sources` listing / `WakeSourceListing` shows (ADR-0070). */
export type WakeAutostartStatus =
  | {
      readonly status: "ok";
      readonly met: boolean;
      readonly loopId?: string;
      readonly problem?: string;
    }
  | { readonly status: "invalid"; readonly reason: string };

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Maximum time the host waits for a source's `autostartWhen` (ADR-0071). */
export const AUTOSTART_CONDITION_TIMEOUT_MS = 3000;

/** Outcome of evaluating a source-defined autostart condition. */
export type AutostartWhenResult =
  | { readonly ok: true; readonly met: boolean }
  | { readonly ok: false; readonly reason: string };

/**
 * Call a source's `autostartWhen` thunk with a bounded wait (ADR-0071). A
 * synchronous throw, rejection, non-boolean return or timeout becomes
 * `{ ok: false, reason }`; only a real boolean counts.
 */
export async function evaluateAutostartWhen(
  evaluate: () => unknown,
  timeoutMs: number = AUTOSTART_CONDITION_TIMEOUT_MS,
): Promise<AutostartWhenResult> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const raw = evaluate();
    const value = await Promise.race([
      Promise.resolve(raw),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`timed out after ${timeoutMs}ms`)), timeoutMs);
      }),
    ]);
    if (typeof value !== "boolean") {
      const kind = value === null ? "null" : typeof value;
      return { ok: false, reason: `autostartWhen must return a boolean (got ${kind})` };
    }
    return { ok: true, met: value };
  } catch (error) {
    return { ok: false, reason: errorMessage(error) };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFileNotFound(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { readonly code?: unknown }).code === "ENOENT"
  );
}

/** Path of one source file's autostart declaration; unrelated extensions have none. */
export function wakeAutostartConfigPath(sourceFile: string): string | undefined {
  if (!sourceFile.endsWith(WAKE_SOURCE_EXTENSION)) return undefined;
  return `${sourceFile.slice(0, -WAKE_SOURCE_EXTENSION.length)}${WAKE_AUTOSTART_CONFIG_SUFFIX}`;
}

/**
 * Parse and validate one declaration file. Strict JSON with an optional BOM;
 * unknown keys at any of the three levels are refused so a typo cannot silently
 * change behavior, and a `loop` that names `schedule`/`source`/`command`/`listen`
 * is refused the same way (those are not part of a declaration).
 */
export function parseWakeAutostartConfig(text: string, file: string): WakeAutostartConfigResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch (error) {
    return { ok: false, reason: `${file}: invalid JSON: ${errorMessage(error)}` };
  }
  if (!isRecord(parsed)) {
    return { ok: false, reason: `${file}: declaration must be a JSON object` };
  }
  for (const key of Object.keys(parsed)) {
    if (key !== "when" && key !== "loop") {
      return { ok: false, reason: `${file}: unknown key "${key}"` };
    }
  }

  let when: WakeAutostartCondition | undefined;
  if (parsed.when !== undefined) {
    if (!isRecord(parsed.when)) {
      return { ok: false, reason: `${file}: "when" must be an object` };
    }
    for (const key of Object.keys(parsed.when)) {
      if (key !== "env" && key !== "path") {
        return { ok: false, reason: `${file}: unknown "when" key "${key}"` };
      }
    }
    const condition: { env?: string; path?: string } = {};
    if (parsed.when.env !== undefined) {
      if (typeof parsed.when.env !== "string") {
        return { ok: false, reason: `${file}: "when.env" must be a string` };
      }
      condition.env = parsed.when.env;
    }
    if (parsed.when.path !== undefined) {
      if (typeof parsed.when.path !== "string") {
        return { ok: false, reason: `${file}: "when.path" must be a string` };
      }
      condition.path = parsed.when.path;
    }
    when = condition;
  }

  if (parsed.loop === undefined) {
    return { ok: false, reason: `${file}: "loop" is required` };
  }
  if (!isRecord(parsed.loop)) {
    return { ok: false, reason: `${file}: "loop" must be an object` };
  }
  const loop = parsed.loop;
  const allowedLoopKeys = new Set(["prompt", "name", "params", "guard", "maxFires", "expiresIn"]);
  for (const key of Object.keys(loop)) {
    if (!allowedLoopKeys.has(key)) {
      return { ok: false, reason: `${file}: unknown "loop" key "${key}"` };
    }
  }
  if (typeof loop.prompt !== "string" || loop.prompt.trim().length === 0) {
    return { ok: false, reason: `${file}: "loop.prompt" must be a non-empty string` };
  }
  if (loop.name !== undefined && typeof loop.name !== "string") {
    return { ok: false, reason: `${file}: "loop.name" must be a string` };
  }
  let params: Record<string, unknown> | undefined;
  if (loop.params !== undefined) {
    const normalized = normalizeWakeParams(loop.params);
    if (!normalized.ok) {
      return { ok: false, reason: `${file}: "loop.params": ${normalized.reason}` };
    }
    params = normalized.params;
  }
  let guard: WakeAutostartGuard | undefined;
  if (loop.guard !== undefined) {
    if (!isRecord(loop.guard)) {
      return { ok: false, reason: `${file}: "loop.guard" must be an object` };
    }
    // The container is data; its fields are validated by the loop-create path so
    // a bad gate becomes a logged autostart `problem` rather than a skipped source.
    guard = loop.guard as WakeAutostartGuard;
  }
  if (
    loop.maxFires !== undefined &&
    (!Number.isInteger(loop.maxFires) || (loop.maxFires as number) < 1)
  ) {
    return { ok: false, reason: `${file}: "loop.maxFires" must be a whole number of at least 1` };
  }
  if (loop.expiresIn !== undefined && typeof loop.expiresIn !== "string") {
    return { ok: false, reason: `${file}: "loop.expiresIn" must be a string` };
  }

  const declaration: WakeAutostartDeclaration = {
    file,
    ...(when === undefined ? {} : { when }),
    loop: {
      prompt: loop.prompt,
      ...(loop.name === undefined ? {} : { name: loop.name }),
      ...(params === undefined ? {} : { params }),
      ...(guard === undefined ? {} : { guard }),
      ...(loop.maxFires === undefined ? {} : { maxFires: loop.maxFires as number }),
      ...(loop.expiresIn === undefined ? {} : { expiresIn: loop.expiresIn as string }),
    },
  };
  return { ok: true, declaration };
}

/**
 * Read the optional autostart declaration beside one source file. A missing file
 * is not an error; an unreadable or invalid one is reported, never thrown.
 */
export async function readWakeAutostartConfig(
  sourceFile: string,
  readTextFile: (file: string) => Promise<string>,
): Promise<WakeAutostartConfigResult> {
  const file = wakeAutostartConfigPath(sourceFile);
  if (file === undefined) return { ok: true };
  let text: string;
  try {
    text = await readTextFile(file);
  } catch (error) {
    if (isFileNotFound(error)) return { ok: true };
    return {
      ok: false,
      reason: `${file}: could not read autostart declaration: ${errorMessage(error)}`,
    };
  }
  return parseWakeAutostartConfig(text, file);
}

/** The context one declaration's `when` clause is evaluated against. */
export interface AutostartConditionContext {
  readonly env: NodeJS.ProcessEnv;
  /** Session directory a relative `path` resolves against. */
  readonly dir: string;
  readonly exists: (absolutePath: string) => Promise<boolean>;
}

/** Default existence check: `stat` succeeds. */
export function autostartPathExists(target: string): Promise<boolean> {
  return stat(target).then(
    () => true,
    () => false,
  );
}

/** Evaluate a declaration's `when` clause; an absent clause always holds. */
export async function evaluateAutostartCondition(
  when: WakeAutostartCondition | undefined,
  ctx: AutostartConditionContext,
): Promise<boolean> {
  if (when === undefined) return true;
  if (when.env !== undefined) {
    const value = ctx.env[when.env];
    if (value === undefined || value.length === 0) return false;
  }
  if (when.path !== undefined) {
    const target = isAbsolute(when.path) ? when.path : resolve(ctx.dir, when.path);
    if (!(await ctx.exists(target))) return false;
  }
  return true;
}

/** Project one entry's declaration and this session's evaluation into the listing shape. */
export function autostartStatus(
  entry: WakeAutostartEntry,
  runtime: WakeAutostartRuntime | undefined,
): WakeAutostartStatus {
  if (entry.declaration === undefined) {
    return { status: "invalid", reason: entry.reason ?? "invalid autostart declaration" };
  }
  if (runtime === undefined) {
    return { status: "ok", met: false };
  }
  return {
    status: "ok",
    met: runtime.met,
    ...(runtime.loopId === undefined ? {} : { loopId: runtime.loopId }),
    ...(runtime.problem === undefined ? {} : { problem: runtime.problem }),
  };
}
