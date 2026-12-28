/**
 * The wake-source commands (ADR-0056, ticket #96):
 *
 * - `/pretty-task-reload-sources` rescans and reloads source files with a
 *   cache-busting timestamp, keeping the old sources when the new set fails.
 * - `/pretty-task-trust-source` writes a project source's path and content
 *   hash into the user-level trust manifest, re-confirming a changed hash and
 *   reporting conflicts or failures from the reload that follows.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { readFile } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";

import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { WAKE_SOURCE_EXTENSION } from "../sources/contract.js";
import { formatDependencyResult } from "../sources/dependencies.js";
import {
  projectWakeSourcesDirectory,
  scanWakeSourceFiles,
  wakeSourceContentHash,
  wakeSourceTrustFile,
} from "../sources/loader.js";
import {
  checkSourceTrust,
  readSourceTrust,
  sourceContentHash,
  trustPathFor,
  trustSourceFile,
} from "../sources/trust.js";
import { ensureScopeWakeSourceWorkspaces } from "../sources/workspace.js";
import type { TaskScope } from "../tasks/base/runtime-state.js";
import type { EventRuntime, SourceReloadReport } from "../tasks/loop/event-runtime.js";

/** Command name for rescanning wake sources, without the leading slash. */
export const RELOAD_SOURCES_COMMAND = "pretty-task-reload-sources";

/** Command name for trusting a project wake source, without the leading slash. */
export const TRUST_SOURCE_COMMAND = "pretty-task-trust-source";

/** What the source commands need from the extension load. */
export interface SourceCommandOptions {
  readonly events: EventRuntime;
  readonly agentDir: string;
  readonly projectDir?: string;
}

function scopeOf(ctx: {
  readonly cwd: string;
  readonly sessionManager: { getSessionId(): string };
}): TaskScope {
  return { cwd: ctx.cwd, sessionId: ctx.sessionManager.getSessionId() };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function listOrNone(values: readonly string[]): string {
  return values.length > 0 ? values.join(", ") : "none";
}

/** Render one reload report as the command output lines. */
export function formatReloadReport(report: SourceReloadReport): string {
  const lines: string[] = [];
  if (report.ok) {
    lines.push("Wake sources reloaded.");
  } else {
    lines.push(
      `Wake source reload failed; previous sources kept running: ${report.error ?? "unknown error"}`,
    );
  }
  lines.push(`Added: ${listOrNone(report.added)}`);
  lines.push(`Changed: ${listOrNone(report.changed)}`);
  lines.push(`Removed: ${listOrNone(report.removed)}`);
  lines.push(`Unchanged: ${listOrNone(report.unchanged)}`);
  if (report.kept.length > 0) lines.push(`Kept previous version: ${report.kept.join(", ")}`);
  if (report.conflicts.length > 0) {
    lines.push(`Conflicts:\n  ${report.conflicts.join("\n  ")}`);
  }
  if (report.failures.length > 0) {
    const shown = report.failures.filter((line) => line !== report.error);
    if (shown.length > 0) lines.push(`Failures:\n  ${shown.join("\n  ")}`);
  }
  if (report.pending.length > 0) {
    lines.push(`Pending trust:\n  ${report.pending.join("\n  ")}`);
  }
  for (const dependency of report.dependencies) {
    const line = formatDependencyResult(dependency);
    if (line !== undefined) lines.push(line);
  }
  return lines.join("\n");
}

function reportWarns(report: SourceReloadReport): boolean {
  return (
    !report.ok ||
    report.conflicts.length > 0 ||
    report.failures.length > 0 ||
    report.pending.length > 0 ||
    report.dependencies.some((result) => !result.ok)
  );
}

function insideDirectory(directory: string, candidate: string): boolean {
  const rel = relative(resolve(directory), candidate);
  return rel.length > 0 && !rel.startsWith("..") && !isAbsolute(rel);
}

function resolveSourceCandidate(argument: string, cwd: string, sourcesDirectory: string): string {
  const direct = isAbsolute(argument) ? resolve(argument) : resolve(cwd, argument);
  if (insideDirectory(sourcesDirectory, direct)) return direct;
  const underSources = resolve(sourcesDirectory, argument);
  if (insideDirectory(sourcesDirectory, underSources)) return underSources;
  return direct;
}

interface TrustTarget {
  readonly kind: "file" | "message";
  readonly path?: string;
  readonly message?: string;
}

async function chooseTrustTarget(
  argument: string,
  options: {
    readonly cwd: string;
    readonly sourcesDirectory: string;
    readonly trustFile: string;
  },
): Promise<TrustTarget> {
  if (argument.length > 0) {
    const candidate = resolveSourceCandidate(argument, options.cwd, options.sourcesDirectory);
    if (!insideDirectory(options.sourcesDirectory, candidate)) {
      return {
        kind: "message",
        message: `Not a project wake source: ${candidate}. Project sources live in ${options.sourcesDirectory}.`,
      };
    }
    if (!candidate.endsWith(WAKE_SOURCE_EXTENSION)) {
      return {
        kind: "message",
        message: `A wake source must be a ${WAKE_SOURCE_EXTENSION} file: ${candidate}.`,
      };
    }
    return { kind: "file", path: candidate };
  }

  const files = await scanWakeSourceFiles(options.sourcesDirectory);
  const trustMap = await readSourceTrust(options.trustFile).catch(() => new Map<string, string>());
  const pending: string[] = [];
  for (const file of files) {
    let content: string;
    try {
      content = await readFile(file, "utf8");
    } catch {
      continue;
    }
    const verdict = checkSourceTrust(trustMap, file, wakeSourceContentHash(content));
    if (verdict !== "trusted") pending.push(file);
  }
  if (pending.length === 0) {
    return { kind: "message", message: "No project wake sources need trust." };
  }
  if (pending.length === 1) {
    const only = pending[0];
    return only === undefined
      ? { kind: "message", message: "No project wake sources need trust." }
      : { kind: "file", path: only };
  }
  return {
    kind: "message",
    message: `Project sources awaiting trust:\n  ${pending.join("\n  ")}\nRun /${TRUST_SOURCE_COMMAND} <path> to trust one.`,
  };
}

async function handleTrust(
  argument: string,
  ctx: ExtensionCommandContext,
  options: SourceCommandOptions,
): Promise<void> {
  const scope = scopeOf(ctx);
  const projectDir = options.projectDir ?? scope.cwd;
  const sourcesDirectory = projectWakeSourcesDirectory(projectDir);
  const trustFile = wakeSourceTrustFile(options.agentDir);
  const target = await chooseTrustTarget(argument.trim(), {
    cwd: scope.cwd,
    sourcesDirectory,
    trustFile,
  });
  if (target.kind === "message" || target.path === undefined) {
    ctx.ui.notify(target.message ?? "No project wake source selected.", "info");
    return;
  }
  const file = target.path;
  let content: string;
  try {
    content = await readFile(file, "utf8");
  } catch (error) {
    ctx.ui.notify(`Could not read project source ${file}: ${errorMessage(error)}`, "warning");
    return;
  }
  const hash = sourceContentHash(content);
  const previous = await readSourceTrust(trustFile).catch(() => new Map<string, string>());
  const oldHash = previous.get(trustPathFor(file));
  let statusLine: string;
  if (oldHash === hash) {
    statusLine = `Already trusted project source: ${file} (sha256 ${hash.slice(0, 12)})`;
  } else {
    try {
      await trustSourceFile(trustFile, file);
    } catch (error) {
      ctx.ui.notify(`Could not trust project source ${file}: ${errorMessage(error)}`, "warning");
      return;
    }
    statusLine =
      oldHash === undefined
        ? `Trusted project source: ${file} (sha256 ${hash.slice(0, 12)})`
        : `Re-confirmed changed project source: ${file} (sha256 ${hash.slice(0, 12)})`;
  }
  const report = await options.events.reload(scope);
  const conflict = report.conflicts.some((line) => line.includes(file));
  const failure = report.failures.some((line) => line.includes(file));
  const level = reportWarns(report) || conflict || failure ? "warning" : "info";
  ctx.ui.notify(`${statusLine}\n${formatReloadReport(report)}`, level);
}

/** Register both wake-source commands with the `pretty-task-` prefix. */
export function registerSourceCommands(pi: ExtensionAPI, options: SourceCommandOptions): void {
  pi.registerCommand(RELOAD_SOURCES_COMMAND, {
    description:
      "Rescan and reload wake source files, keeping the previous sources when the new set fails",
    handler: async (_args, ctx) => {
      const scope = scopeOf(ctx);
      const configUpdates = await ensureScopeWakeSourceWorkspaces({
        agentDir: options.agentDir,
        projectDir: options.projectDir ?? scope.cwd,
      });
      const report = await options.events.reload(scope);
      const lines = [
        ...configUpdates.map((update) => `Workspace config ${update.action}: ${update.file}`),
        formatReloadReport(report),
      ];
      ctx.ui.notify(lines.join("\n"), reportWarns(report) ? "warning" : "info");
    },
  });
  pi.registerCommand(TRUST_SOURCE_COMMAND, {
    description:
      "Trust a project wake source by path and content hash, re-confirming a changed file",
    handler: async (args, ctx) => {
      await handleTrust(args, ctx, options);
    },
  });
}
