/**
 * One wake-source file through read, trust check, cache-busted import and
 * shape validation (ADR-0056, ADR-0061). The loader binds the real state
 * store after this returns; the bounded trial binds a temporary one.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";
import {
  readWakeAutostartConfig,
  type WakeAutostartEntry,
  wakeAutostartConfigPath,
} from "./autostart.js";
import { readWakeParamsConfig } from "./config.js";
import { WakeSourceContextController, type WakeSourceTimers } from "./context.js";
import { checkSourceApiVersion, checkSourceShape, type WakeSource } from "./contract.js";
import type { LoadedWakeSource } from "./handle.js";
import { checkSourceTrust, sourceContentHash } from "./trust.js";

export interface WakeSourceFileCheckOptions {
  readonly layer: "user" | "project";
  readonly file: string;
  readonly trustMap: ReadonlyMap<string, string>;
  readonly now: () => number;
  readonly log: (message: string) => void;
  readonly notify: (message: string) => void;
  readonly importModule: (url: string) => Promise<unknown>;
  readonly readTextFile: (file: string) => Promise<string>;
  readonly timers?: WakeSourceTimers;
  readonly cacheBust?: string;
  /** Reuse a previous load's handle when the file hash and config params still match. */
  readonly reuse?: (fingerprint: WakeSourceReuseFingerprint) => LoadedWakeSource | undefined;
}

/** Identity of one checked file and config, used to reuse an unchanged handle (ADR-0065). */
export interface WakeSourceReuseFingerprint {
  readonly layer: "user" | "project";
  readonly file: string;
  readonly hash: string;
  readonly canonicalParams?: string;
}
export interface WakeSourceFileCheckResult {
  readonly hash?: string;
  readonly source?: WakeSource;
  readonly context?: WakeSourceContextController;
  readonly describe?: string;
  readonly factory?: (ctx: unknown) => unknown;
  readonly dir?: string;
  readonly code?: string;
  readonly reason?: string;
  /** Fixed source-level config params (ADR-0065); absent when no config file. */
  readonly params?: Record<string, unknown>;
  readonly canonicalParams?: string;
  /** Autostart declaration beside the source (ADR-0070); absent when the file has none. */
  readonly autostart?: WakeAutostartEntry;
  /** Previous handle reused when the source file and config did not change. */
  readonly reused?: LoadedWakeSource;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Default file reader; the loader and trial accept an injectable seam. */
export function readWakeSourceText(file: string): Promise<string> {
  return readFile(file, "utf8");
}

/** Check, import, construct and validate one user or project source file. */
export async function checkWakeSourceFile(
  options: WakeSourceFileCheckOptions,
): Promise<WakeSourceFileCheckResult> {
  const { layer, file } = options;
  let text: string;
  try {
    text = await options.readTextFile(file);
  } catch (error) {
    return {
      code: "read-failed",
      reason: `could not read source file: ${errorMessage(error)}`,
    };
  }
  const hash = sourceContentHash(text);
  if (layer === "project") {
    const verdict = checkSourceTrust(options.trustMap, file, hash);
    if (verdict === "untrusted") {
      return { hash, code: "trust-required", reason: "project source needs trust" };
    }
    if (verdict === "changed") {
      return { hash, code: "trust-changed", reason: "source changed since it was trusted" };
    }
  }
  const configResult = await readWakeParamsConfig(file, options.readTextFile);
  if (!configResult.ok) {
    return { hash, code: "invalid-config", reason: configResult.reason };
  }
  const config = configResult.config;
  const configFields =
    config === undefined
      ? {}
      : { params: { ...config.params }, canonicalParams: config.canonicalParams };
  const autostartResult = await readWakeAutostartConfig(file, options.readTextFile);
  let autostart: WakeAutostartEntry | undefined;
  if (!autostartResult.ok) {
    const autostartFile = wakeAutostartConfigPath(file) ?? file;
    autostart = { file: autostartFile, reason: autostartResult.reason };
    options.log(`wake source ${file}: ignoring autostart declaration: ${autostartResult.reason}`);
  } else if (autostartResult.declaration !== undefined) {
    autostart = {
      file: autostartResult.declaration.file,
      declaration: autostartResult.declaration,
    };
  }
  const autostartFields = autostart === undefined ? {} : { autostart };
  const reused = options.reuse?.({
    layer,
    file,
    hash,
    ...(config === undefined ? {} : { canonicalParams: config.canonicalParams }),
  });
  if (reused !== undefined) {
    return { hash, reused, ...configFields, ...autostartFields };
  }
  let imported: unknown;
  try {
    const query = new URLSearchParams({ v: hash.slice(0, 16) });
    if (options.cacheBust !== undefined) query.set("t", options.cacheBust);
    imported = await options.importModule(`${pathToFileURL(file).href}?${query.toString()}`);
  } catch (error) {
    return { hash, code: "import-failed", reason: errorMessage(error) };
  }
  const moduleValue = imported as Record<string, unknown> | undefined;
  const versionProblem = checkSourceApiVersion(moduleValue?.apiVersion);
  if (versionProblem !== undefined) {
    return { hash, code: "unsupported-api-version", reason: versionProblem };
  }
  const factory = moduleValue?.default;
  if (typeof factory !== "function") {
    return {
      hash,
      code: "invalid-shape",
      reason: "module must default-export a factory function",
    };
  }
  const context = new WakeSourceContextController({
    dir: dirname(file),
    now: options.now,
    log: options.log,
    notify: options.notify,
    ...(options.timers === undefined ? {} : { timers: options.timers }),
    ...(config === undefined ? {} : { params: { ...config.params } }),
  });
  let produced: unknown;
  try {
    produced = (factory as (ctx: unknown) => unknown)(context.ctx);
  } catch (error) {
    context.dispose();
    return { hash, code: "factory-failed", reason: errorMessage(error) };
  }
  const shape = checkSourceShape(produced);
  if (!shape.ok) {
    context.dispose();
    return { hash, code: "invalid-shape", reason: shape.reason };
  }
  return {
    hash,
    source: shape.source,
    context,
    factory: factory as (ctx: unknown) => unknown,
    dir: dirname(file),
    ...(shape.source.describe === undefined ? {} : { describe: shape.source.describe }),
    ...(config === undefined
      ? {}
      : { params: { ...config.params }, canonicalParams: config.canonicalParams }),
    ...autostartFields,
  };
}
