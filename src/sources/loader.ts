/**
 * Wake-source discovery and loading (ADR-0056).
 *
 * User sources under `<agentDir>/pretty-task/sources/*.ts` load automatically;
 * project sources under `<projectDir>/.pi/pretty-task/sources/*.ts` stay
 * `pending` until the user trusts that exact file content in the user-level
 * trust list. Trust is checked before the project file is imported, so an
 * untrusted file is never executed. Each file is validated (apiVersion, factory
 * shape), its factory runs with the guarded context, and
 * its state is bound only after the source is accepted.
 *
 * One bad file never takes down the others: it becomes a `skipped` entry with a
 * reason. Duplicate ids follow builtin > user > project; the losing source is
 * skipped and a notice is emitted.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

import { resolveAgentDirectory } from "../config/settings.js";
import { WakeSourceContextController, type WakeSourceTimers } from "./context.js";
import {
  checkSourceApiVersion,
  checkSourceShape,
  WAKE_SOURCE_EXTENSION,
  type WakeSource,
  type WakeSourceLayer,
} from "./contract.js";
import {
  ensureWorkspaceDependencies,
  formatDependencyResult,
  type NpmInstallRunner,
  type WorkspaceDependenciesResult,
} from "./dependencies.js";
import { LoadedWakeSource } from "./handle.js";
import { SourceStateStore, sourceStatePath } from "./state.js";
import {
  checkSourceTrust,
  readSourceTrust,
  SOURCE_TRUST_FILE,
  sourceContentHash,
} from "./trust.js";
import {
  ensureWakeSourceWorkspace,
  projectWakeSourceWorkspaceDirectory,
  userWakeSourceWorkspaceDirectory,
} from "./workspace.js";

export type WakeSourceEntryStatus = "loaded" | "pending" | "skipped";

export interface WakeSourceEntry {
  readonly layer: WakeSourceLayer;
  readonly file?: string;
  readonly hash?: string;
  readonly status: WakeSourceEntryStatus;
  readonly id?: string;
  readonly describe?: string;
  readonly code?: string;
  readonly reason?: string;
  readonly handle?: LoadedWakeSource;
}

export interface WakeSourcesSnapshot {
  readonly entries: readonly WakeSourceEntry[];
  readonly loaded: readonly LoadedWakeSource[];
  readonly pending: readonly WakeSourceEntry[];
  readonly skipped: readonly WakeSourceEntry[];
  readonly notices: readonly string[];
  readonly dependencies: readonly WorkspaceDependenciesResult[];
}

export interface BuiltinWakeSource {
  readonly source: WakeSource;
  readonly dir: string;
}

export interface WakeSourcesLoadOptions {
  /** Project root; project sources and `(sessionId, sourceId)` state live here. */
  readonly projectDir: string;
  /** User agent dir; defaults to `$PI_CODING_AGENT_DIR` or `~/.pi/agent`. */
  readonly agentDir?: string;
  readonly sessionId: string;
  readonly now?: () => number;
  readonly log?: (message: string) => void;
  readonly notify?: (message: string) => void;
  readonly timers?: WakeSourceTimers;
  /** Built-in sources: highest priority on id conflicts, never trusted or imported. */
  readonly builtins?: readonly BuiltinWakeSource[];
  /** Override the user-level trust list path (tests or a custom agent dir). */
  readonly trustFile?: string;
  /** Module importer seam (tests); defaults to dynamic `import(url)`. */
  readonly importModule?: (url: string) => Promise<unknown>;
  /** Read-file seam (tests); defaults to `readFile(file, "utf8")`. */
  readonly readTextFile?: (file: string) => Promise<string>;
  /** Timestamp token appended as `?t=` so a reload gets past the ESM module cache. */
  readonly cacheBust?: string;
  /** Dependency installer seam (tests); defaults to running `npm install`. */
  readonly runNpmInstall?: NpmInstallRunner;
}

/** Resolve the user agent dir from `$PI_CODING_AGENT_DIR` or the home default. */
export function resolveAgentDir(env?: NodeJS.ProcessEnv): string {
  return resolveAgentDirectory(env);
}

/** User-level source directory (`<agentDir>/pretty-task/sources`). */
export function userWakeSourcesDirectory(agentDir: string): string {
  return join(userWakeSourceWorkspaceDirectory(agentDir), "sources");
}

/** Project-level source directory (`<projectDir>/.pi/pretty-task/sources`). */
export function projectWakeSourcesDirectory(projectDir: string): string {
  return join(projectWakeSourceWorkspaceDirectory(projectDir), "sources");
}

/** The user-level trust list that gates project sources. */
export function wakeSourceTrustFile(agentDir: string): string {
  return join(userWakeSourceWorkspaceDirectory(agentDir), SOURCE_TRUST_FILE);
}

/** SHA-256 content hash of one source file, recorded in the trust list. */
export function wakeSourceContentHash(content: string): string {
  return sourceContentHash(content);
}

/** Non-recursive listing of `.ts` files in one source directory, sorted. */
export async function scanWakeSourceFiles(directory: string): Promise<string[]> {
  try {
    const entries = await readdir(directory, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isFile() && entry.name.endsWith(WAKE_SOURCE_EXTENSION))
      .map((entry) => join(directory, entry.name))
      .sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Stop every loaded source in a snapshot and let their state flush. */
export async function stopWakeSources(snapshot: WakeSourcesSnapshot): Promise<void> {
  await Promise.allSettled(snapshot.loaded.map((source) => source.stop()));
}

interface Candidate {
  readonly id?: string;
  readonly layer: WakeSourceLayer;
  readonly file?: string;
  readonly hash?: string;
  readonly describe?: string;
  readonly source?: WakeSource;
  readonly context?: WakeSourceContextController;
  readonly code?: string;
  readonly reason?: string;
}

/**
 * Discover, trust-check, import and validate every wake source for one
 * session. Never throws for a single bad file; inspect `skipped` and `pending`.
 */
export async function loadWakeSources(
  options: WakeSourcesLoadOptions,
): Promise<WakeSourcesSnapshot> {
  const agentDir = options.agentDir ?? resolveAgentDir();
  const trustFile = options.trustFile ?? wakeSourceTrustFile(agentDir);
  const now = options.now ?? Date.now;
  const log = options.log ?? (() => undefined);
  const notify = options.notify ?? (() => undefined);
  const readTextFile = options.readTextFile ?? ((file: string) => readFile(file, "utf8"));
  const importModule =
    options.importModule ?? (async (url: string) => (await import(url)) as unknown);

  const notices: string[] = [];
  const entryFor = (candidate: Candidate, status: WakeSourceEntryStatus): WakeSourceEntry => {
    const base: Record<string, unknown> = { layer: candidate.layer, status };
    if (candidate.id !== undefined) base.id = candidate.id;
    if (candidate.file !== undefined) base.file = candidate.file;
    if (candidate.hash !== undefined) base.hash = candidate.hash;
    if (candidate.describe !== undefined) base.describe = candidate.describe;
    if (candidate.code !== undefined) base.code = candidate.code;
    if (candidate.reason !== undefined) base.reason = candidate.reason;
    return base as unknown as WakeSourceEntry;
  };

  const candidates: Candidate[] = [];
  for (const builtin of options.builtins ?? []) {
    const context = new WakeSourceContextController({
      dir: builtin.dir,
      now,
      log,
      notify,
      ...(options.timers !== undefined ? { timers: options.timers } : {}),
    });
    candidates.push({
      layer: "builtin",
      id: builtin.source.id,
      source: builtin.source,
      context,
      describe: builtin.source.describe,
    });
  }

  let trustMap: Map<string, string> = new Map();
  try {
    trustMap = await readSourceTrust(trustFile);
  } catch (error) {
    log(`wake sources: could not read trust list ${trustFile}: ${errorMessage(error)}`);
  }

  const loadFile = async (layer: "user" | "project", file: string): Promise<Candidate> => {
    let text: string;
    try {
      text = await readTextFile(file);
    } catch (error) {
      return {
        layer,
        file,
        code: "read-failed",
        reason: `could not read source file: ${errorMessage(error)}`,
      };
    }
    const hash = wakeSourceContentHash(text);
    if (layer === "project") {
      const verdict = checkSourceTrust(trustMap, file, hash);
      if (verdict === "untrusted") {
        return { layer, file, hash, code: "trust-required", reason: "project source needs trust" };
      }
      if (verdict === "changed") {
        return {
          layer,
          file,
          hash,
          code: "trust-changed",
          reason: "source changed since it was trusted",
        };
      }
    }
    let imported: unknown;
    try {
      const query = new URLSearchParams({ v: hash.slice(0, 16) });
      if (options.cacheBust !== undefined) query.set("t", options.cacheBust);
      imported = await importModule(`${pathToFileURL(file).href}?${query.toString()}`);
    } catch (error) {
      return { layer, file, hash, code: "import-failed", reason: errorMessage(error) };
    }
    const moduleValue = imported as Record<string, unknown> | undefined;
    const namedVersion = moduleValue?.apiVersion;
    const versionProblem = checkSourceApiVersion(namedVersion);
    if (versionProblem !== undefined) {
      return { layer, file, hash, code: "unsupported-api-version", reason: versionProblem };
    }
    const factory = moduleValue?.default;
    if (typeof factory !== "function") {
      return {
        layer,
        file,
        hash,
        code: "invalid-shape",
        reason: "module must default-export a factory function",
      };
    }
    const context = new WakeSourceContextController({
      dir: dirname(file),
      now,
      log,
      notify,
      ...(options.timers !== undefined ? { timers: options.timers } : {}),
    });
    let produced: unknown;
    try {
      produced = (factory as (ctx: unknown) => unknown)(context.ctx);
    } catch (error) {
      context.dispose();
      return { layer, file, hash, code: "factory-failed", reason: errorMessage(error) };
    }
    const shape = checkSourceShape(produced);
    if (!shape.ok) {
      context.dispose();
      return { layer, file, hash, code: "invalid-shape", reason: shape.reason };
    }
    return { layer, file, hash, source: shape.source, context, describe: shape.source.describe };
  };

  const dependencies: WorkspaceDependenciesResult[] = [];
  for (const update of await ensureWakeSourceWorkspace(
    userWakeSourceWorkspaceDirectory(agentDir),
  )) {
    log(`wake source workspace config ${update.action}: ${update.file}`);
  }
  const userDependencies = await ensureWorkspaceDependencies(
    userWakeSourceWorkspaceDirectory(agentDir),
    options.runNpmInstall,
  );
  dependencies.push(userDependencies);
  const userDependencyLine = formatDependencyResult(userDependencies);
  if (userDependencyLine !== undefined) log(userDependencyLine);
  for (const file of await scanWakeSourceFiles(userWakeSourcesDirectory(agentDir))) {
    candidates.push(await loadFile("user", file));
  }
  for (const update of await ensureWakeSourceWorkspace(
    projectWakeSourceWorkspaceDirectory(options.projectDir),
  )) {
    log(`wake source workspace config ${update.action}: ${update.file}`);
  }
  const projectDependencies = await ensureWorkspaceDependencies(
    projectWakeSourceWorkspaceDirectory(options.projectDir),
    options.runNpmInstall,
  );
  dependencies.push(projectDependencies);
  const projectDependencyLine = formatDependencyResult(projectDependencies);
  if (projectDependencyLine !== undefined) log(projectDependencyLine);
  for (const file of await scanWakeSourceFiles(projectWakeSourcesDirectory(options.projectDir))) {
    candidates.push(await loadFile("project", file));
  }

  const entries: WakeSourceEntry[] = [];
  const loaded: LoadedWakeSource[] = [];
  const pending: WakeSourceEntry[] = [];
  const skipped: WakeSourceEntry[] = [];
  const winners = new Map<string, { layer: WakeSourceLayer; file?: string }>();

  for (const candidate of candidates) {
    if (candidate.source === undefined || candidate.context === undefined) {
      const entry = entryFor(candidate, "pending");
      const isPending = candidate.code === "trust-required" || candidate.code === "trust-changed";
      const finalEntry = isPending ? entry : entryFor(candidate, "skipped");
      entries.push(finalEntry);
      if (isPending) {
        pending.push(finalEntry);
      } else {
        skipped.push(finalEntry);
        const where = candidate.file ?? "(unknown)";
        const message = `wake source skipped (${candidate.layer} ${where}): ${candidate.reason ?? "unknown"}`;
        notices.push(message);
        log(message);
        notify(message);
      }
      continue;
    }
    const sourceId = candidate.source.id;
    const winner = winners.get(sourceId);
    if (winner !== undefined) {
      candidate.context.dispose();
      const entry = entryFor({ ...candidate, id: sourceId }, "skipped");
      const withCode: WakeSourceEntry = {
        ...entry,
        code: "duplicate-id",
        reason: `id "${sourceId}" is already provided by ${winner.layer}${winner.file ? ` (${winner.file})` : ""}`,
      };
      entries.push(withCode);
      skipped.push(withCode);
      const message = `wake source id conflict: "${sourceId}" from ${candidate.layer}${candidate.file ? ` (${candidate.file})` : ""} skipped because ${winner.layer} already defines it`;
      notices.push(message);
      log(message);
      notify(message);
      continue;
    }
    const statePath = sourceStatePath(
      { cwd: options.projectDir, sessionId: options.sessionId },
      sourceId,
    );
    const store = new SourceStateStore(statePath);
    try {
      await store.load();
    } catch (error) {
      log(`wake source "${sourceId}": could not load state: ${errorMessage(error)}`);
    }
    candidate.context.bind(store);
    const handle = new LoadedWakeSource({
      source: candidate.source,
      layer: candidate.layer,
      ...(candidate.file !== undefined ? { file: candidate.file } : {}),
      ...(candidate.hash !== undefined ? { hash: candidate.hash } : {}),
      context: candidate.context,
      now,
      log,
    });
    winners.set(sourceId, {
      layer: candidate.layer,
      ...(candidate.file !== undefined ? { file: candidate.file } : {}),
    });
    const entry: WakeSourceEntry = {
      ...entryFor({ ...candidate, id: sourceId }, "loaded"),
      handle,
    };
    entries.push(entry);
    loaded.push(handle);
  }

  return { entries, loaded, pending, skipped, notices, dependencies };
}
