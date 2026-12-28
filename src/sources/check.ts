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

import { WakeSourceContextController, type WakeSourceTimers } from "./context.js";
import { checkSourceApiVersion, checkSourceShape, type WakeSource } from "./contract.js";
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
  };
}
