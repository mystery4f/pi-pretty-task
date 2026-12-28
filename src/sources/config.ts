/**
 * Source-level params config (ADR-0065): a `<stem>.params.json` file beside a
 * user or project wake source supplies the fixed top-level params for that
 * source. The file is read once with the source during check/reload, never
 * watched, and its object is shallow-merged over each loop's own params (loop
 * keys win, nested values replaced whole).
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { WAKE_SOURCE_EXTENSION } from "./contract.js";
import { freezeWakeParams, normalizeWakeParams, type WakeParams } from "./params.js";

/** Suffix of a source's params config file, next to its `.ts` file. */
export const WAKE_PARAMS_CONFIG_SUFFIX = ".params.json";

export interface WakeParamsConfig {
  readonly file: string;
  /** Frozen canonical fixed params for the source's default instance. */
  readonly params: WakeParams;
  readonly canonicalParams: string;
}

export type WakeParamsConfigResult =
  | { readonly ok: true; readonly config?: WakeParamsConfig }
  | { readonly ok: false; readonly reason: string };

export type EffectiveWakeParamsResult =
  | { readonly ok: true; readonly params?: WakeParams; readonly canonicalParams?: string }
  | { readonly ok: false; readonly reason: string };

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isFileNotFound(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { readonly code?: unknown }).code === "ENOENT"
  );
}

/** Path of one source file's params config; unrelated extensions have none. */
export function wakeParamsConfigPath(sourceFile: string): string | undefined {
  if (!sourceFile.endsWith(WAKE_SOURCE_EXTENSION)) return undefined;
  return `${sourceFile.slice(0, -WAKE_SOURCE_EXTENSION.length)}${WAKE_PARAMS_CONFIG_SUFFIX}`;
}

/** Parse and validate the text of one params config file. */
export function parseWakeParamsConfig(text: string, file: string): WakeParamsConfigResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch (error) {
    return { ok: false, reason: `${file}: invalid JSON: ${errorMessage(error)}` };
  }
  const normalized = normalizeWakeParams(parsed);
  if (!normalized.ok) return { ok: false, reason: `${file}: ${normalized.reason}` };
  const canonicalParams = JSON.stringify(normalized.params);
  return {
    ok: true,
    config: {
      file,
      params: freezeWakeParams(normalized.params),
      canonicalParams,
    },
  };
}

/**
 * Read the optional params config beside one source file. A missing file is
 * not an error; an unreadable, invalid or oversized one is.
 */
export async function readWakeParamsConfig(
  sourceFile: string,
  readTextFile: (file: string) => Promise<string>,
): Promise<WakeParamsConfigResult> {
  const file = wakeParamsConfigPath(sourceFile);
  if (file === undefined) return { ok: true };
  let text: string;
  try {
    text = await readTextFile(file);
  } catch (error) {
    if (isFileNotFound(error)) return { ok: true };
    return {
      ok: false,
      reason: `${file}: could not read params config: ${errorMessage(error)}`,
    };
  }
  return parseWakeParamsConfig(text, file);
}

/**
 * Resolve one loop's effective params against a source's fixed config params
 * (ADR-0059, ADR-0065). Without a fixed config the loop's own params keep their
 * old meaning; with one, the result is always an object, shallow-merged with
 * loop keys winning. The merged result is normalized, canonicalized, frozen and
 * checked against the same 4096-byte bound.
 */
export function effectiveWakeParams(
  fixedParams: Readonly<Record<string, unknown>> | undefined,
  loopParams: Readonly<Record<string, unknown>> | undefined,
): EffectiveWakeParamsResult {
  const normalizedLoop = loopParams === undefined ? undefined : normalizeWakeParams(loopParams);
  if (normalizedLoop !== undefined && !normalizedLoop.ok) {
    return { ok: false, reason: normalizedLoop.reason };
  }
  if (fixedParams === undefined) {
    if (normalizedLoop === undefined) return { ok: true };
    const canonicalParams = JSON.stringify(normalizedLoop.params);
    return {
      ok: true,
      params: freezeWakeParams(normalizedLoop.params),
      canonicalParams,
    };
  }
  const normalizedFixed = normalizeWakeParams(fixedParams);
  if (!normalizedFixed.ok) return { ok: false, reason: normalizedFixed.reason };
  const merged: Record<string, unknown> = { ...normalizedFixed.params };
  if (normalizedLoop !== undefined) {
    for (const [key, value] of Object.entries(normalizedLoop.params)) merged[key] = value;
  }
  const normalized = normalizeWakeParams(merged);
  if (!normalized.ok) return { ok: false, reason: normalized.reason };
  const canonicalParams = JSON.stringify(normalized.params);
  return {
    ok: true,
    params: freezeWakeParams(normalized.params),
    canonicalParams,
  };
}
