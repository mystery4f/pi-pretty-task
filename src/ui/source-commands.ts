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
import { basename, isAbsolute, relative, resolve } from "node:path";

import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { WAKE_SOURCE_EXTENSION } from "../sources/contract.js";
import {
  formatDependencyResult,
  type WorkspaceDependenciesResult,
} from "../sources/dependencies.js";
import {
  type BuiltinWakeSource,
  projectWakeSourcesDirectory,
  scanWakeSourceFiles,
  wakeSourceContentHash,
  wakeSourceTrustFile,
} from "../sources/loader.js";
import { canonicalWakeParams } from "../sources/params.js";
import {
  runWakeSourceTrial,
  WAKE_SOURCE_TRIAL_STOP_TIMEOUT_MS,
  type WakeSourceTrialResult,
} from "../sources/trial.js";
import {
  checkSourceTrust,
  readSourceTrust,
  sourceContentHash,
  trustPathFor,
  trustSourceFile,
} from "../sources/trust.js";
import { ensureScopeWakeSourceWorkspaces } from "../sources/workspace.js";
import { formatAge, formatDuration } from "../tasks/base/format.js";
import type { TaskScope } from "../tasks/base/runtime-state.js";
import type { EventRuntime, SourceReloadReport } from "../tasks/loop/event-runtime.js";
import type { LoopTasks } from "../tasks/loop/loop-tasks.js";
import type { PanelWakeSource } from "./panel/model.js";
import {
  readWakeSourceView,
  wakeSourceListenerText,
  wakeSourceStateText,
} from "./wake-source-view.js";

/** Command name for rescanning wake sources, without the leading slash. */
export const RELOAD_SOURCES_COMMAND = "pretty-task-reload-sources";

/** Command name for trusting a project wake source, without the leading slash. */
export const TRUST_SOURCE_COMMAND = "pretty-task-trust-source";

/** Command name for the read-only probe and bounded temporary trial, without the leading slash. */
export const TEST_SOURCE_COMMAND = "pretty-task-test-source";

/** What the source commands need from the extension load. */
export interface SourceCommandOptions {
  readonly events: EventRuntime;
  readonly loops: LoopTasks;
  readonly agentDir: string;
  readonly projectDir?: string;
  /** Built-in sources the runtime loaded, matched by id when a built-in is trialled. */
  readonly builtins?: readonly BuiltinWakeSource[];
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

const TEST_SOURCE_USAGE = [
  "Usage: /pretty-task-test-source <id> [--listen <seconds>]",
  "  <id>: a loaded source id, or a source file name (with or without .ts) for a source that failed to load.",
  "  --listen <seconds>: run watch() in a temporary context for 1-600 seconds (real network/API calls possible; no cursor saved; no loop woken).",
].join("\n");

const TRIAL_WARNING =
  "Trial warning: watch() runs for real and may make real network/API calls or read credentials beside the source. State is temporary (cursor not saved), no loop is woken, and existing listeners keep running.";

const TRIAL_REMINDER =
  "Reminder: watch() may make real network/API calls; state was temporary and no loop was woken.";

interface ParsedTestSourceArgs {
  readonly id: string;
  readonly listenSeconds?: number;
  readonly error?: string;
}

function parseTestSourceArgs(raw: string): ParsedTestSourceArgs {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return { id: "", error: "Missing source id." };
  const tokens = trimmed.split(/\s+/);
  const id = tokens[0] ?? "";
  if (id.startsWith("--")) return { id: "", error: `Missing source id before "${id}".` };
  if (tokens.length === 1) return { id };
  const second = tokens[1] ?? "";
  if (second !== "--listen") {
    const kind = second.startsWith("--") ? "Unknown argument" : "Unexpected extra argument";
    return { id: "", error: `${kind} "${second}".` };
  }
  if (tokens.length < 3) return { id: "", error: "--listen requires <seconds>." };
  if (tokens.length > 3) {
    return { id: "", error: `Unexpected extra argument "${tokens[3] ?? ""}".` };
  }
  const rawSeconds = tokens[2] ?? "";
  if (!/^\d+$/.test(rawSeconds)) {
    return {
      id: "",
      error: `--listen <seconds> must be an integer from 1 to 600; got "${rawSeconds}".`,
    };
  }
  const seconds = Number(rawSeconds);
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 600) {
    return {
      id: "",
      error: `--listen <seconds> must be an integer from 1 to 600; got "${rawSeconds}".`,
    };
  }
  return { id, listenSeconds: seconds };
}

function sourceName(source: PanelWakeSource): string {
  return source.sourceId ?? source.id;
}

function discoveredSourceNames(sources: readonly PanelWakeSource[]): string[] {
  return [...new Set(sources.map((source) => sourceName(source)))];
}

function resolveSourceMatches(
  query: string,
  sources: readonly PanelWakeSource[],
): readonly PanelWakeSource[] {
  const byId = sources.filter((source) => source.sourceId === query);
  if (byId.length > 0) return byId;
  return sources.filter((source) => {
    if (source.sourceId !== undefined || source.file === undefined) return false;
    const file = basename(source.file);
    return file === query || basename(source.file, WAKE_SOURCE_EXTENSION) === query;
  });
}

function sourceNextSteps(code: string | undefined, file: string | undefined): string[] {
  if (code === "trust-required" || code === "trust-changed") {
    return [
      file === undefined
        ? "Next: run /pretty-task-trust-source <path>."
        : `Next: /pretty-task-trust-source ${file}`,
    ];
  }
  if (code === "read-failed") {
    return ["Next: check the source path and run /pretty-task-reload-sources."];
  }
  if (code === "import-failed") {
    return ["Next: fix the import or dependency error, then run /pretty-task-reload-sources."];
  }
  if (
    code === "unsupported-api-version" ||
    code === "invalid-shape" ||
    code === "factory-failed" ||
    code === "duplicate-id"
  ) {
    return ["Next: fix the source and run /pretty-task-reload-sources."];
  }
  if (code === "id-changed") {
    return ["Next: run /pretty-task-reload-sources, then retry."];
  }
  return [];
}

function nextStepsForSource(source: PanelWakeSource): string[] {
  const steps = sourceNextSteps(source.code, source.file);
  if (steps.length > 0) return steps;
  if (source.state !== "found") {
    return ["Next: fix the source and run /pretty-task-reload-sources."];
  }
  return [];
}

function appendDependencyFailures(
  lines: string[],
  dependencies: readonly WorkspaceDependenciesResult[],
): void {
  const failures = dependencies.filter((result) => !result.ok);
  for (const failure of failures) {
    const line = formatDependencyResult(failure);
    if (line !== undefined) lines.push(line);
  }
  if (failures.length > 0) {
    lines.push("Next: fix the workspace package.json and run /pretty-task-reload-sources.");
  }
}

function formatWakeSourceDetail(source: PanelWakeSource, sessionId: string, now: number): string[] {
  const lines = [
    `id: ${sourceName(source)}`,
    `layer: ${source.layer}`,
    `file: ${source.file ?? "(builtin)"}`,
    `describe: ${source.describe ?? "(none)"}`,
    ...(source.params === undefined ? [] : [`params: ${canonicalWakeParams(source.params)}`]),
    `state: ${wakeSourceStateText(source)}`,
  ];
  if (source.code !== undefined) lines.push(`code: ${source.code}`);
  if (source.reason !== undefined) lines.push(`reason: ${source.reason}`);
  const status = source.listeners.length > 0 ? "listening" : "idle";
  lines.push(`listeners: ${status} (${wakeSourceListenerText(source.listeners, sessionId)})`);
  const lastEvent =
    source.lastEventAt === undefined
      ? "never"
      : `${new Date(source.lastEventAt).toISOString()} (${formatAge(now - source.lastEventAt)} ago)`;
  lines.push(`last event: ${lastEvent}`);
  lines.push(`last error: ${source.lastError ?? "none"}`);
  if (source.exclusiveNotice !== undefined) lines.push(`Notice: ${source.exclusiveNotice}`);
  return lines;
}

/** Render the outcome of one bounded trial as one notification body. */
export function formatTrialReport(result: WakeSourceTrialResult): string {
  if (!result.ok) {
    return [
      `Could not start trial for wake source "${result.id}": ${result.code}: ${result.reason}`,
      ...sourceNextSteps(result.code, result.file),
    ].join("\n");
  }
  const lines = [
    `Trial source: ${result.id} [${result.layer}]${result.file === undefined ? " · (builtin)" : ` · ${result.file}`}`,
    `describe: ${result.describe ?? "(none)"}`,
  ];
  const watchText =
    result.end === "timeout"
      ? "timeout"
      : result.end === "returned"
        ? "returned before timeout"
        : `failed: ${result.watchError ?? "unknown error"}`;
  lines.push(`watch: ${watchText}`);
  if (result.stopTimedOut) {
    lines.push(`stop timed out after ${String(WAKE_SOURCE_TRIAL_STOP_TIMEOUT_MS / 1000)}s`);
  } else if (result.stopError !== undefined) {
    lines.push(`stop failed: ${result.stopError}`);
  }
  lines.push(
    `Summary: ${formatDuration(result.durationMs)}, ${String(result.eventCount)} event(s), ${String(result.logCount)} log line(s), ${String(result.notifyCount)} notification(s)`,
  );
  if (result.eventCount === 0) {
    lines.push("Events: none");
  } else {
    lines.push(`Events (${String(result.eventCount)}):`);
    for (const event of result.events) lines.push(`  ${event.key} · at ${String(event.at)}`);
    const hidden = result.eventCount - result.events.length;
    if (hidden > 0) lines.push(`  … ${String(hidden)} more event(s) not shown`);
  }
  if (result.logCount > 0) {
    lines.push(`Log (${String(result.logCount)}):`);
    for (const line of result.logs) lines.push(`  ${line}`);
    const hidden = result.logCount - result.logs.length;
    if (hidden > 0) lines.push(`  … ${String(hidden)} more log line(s) not shown`);
  }
  if (result.notifyCount > 0) {
    lines.push(`Notify (${String(result.notifyCount)}):`);
    for (const line of result.notifies) lines.push(`  ${line}`);
    const hidden = result.notifyCount - result.notifies.length;
    if (hidden > 0) lines.push(`  … ${String(hidden)} more notify line(s) not shown`);
  }
  lines.push(TRIAL_REMINDER);
  return lines.join("\n");
}

function refusalLines(prefix: string, source: PanelWakeSource, sessionId: string): string[] {
  return [
    `${prefix}: ${wakeSourceStateText(source)}`,
    ...formatWakeSourceDetail(source, sessionId, Date.now()),
    ...nextStepsForSource(source),
  ];
}

async function handleTestSource(
  args: string,
  ctx: ExtensionCommandContext,
  options: SourceCommandOptions,
): Promise<void> {
  const scope = scopeOf(ctx);
  const view = await readWakeSourceView(options.events, options.loops, scope);
  const parsed = parseTestSourceArgs(args);
  if (parsed.error !== undefined) {
    const lines = [
      TEST_SOURCE_USAGE,
      parsed.error,
      `Discovered sources: ${listOrNone(discoveredSourceNames(view.sources))}`,
    ];
    appendDependencyFailures(lines, view.dependencies);
    ctx.ui.notify(lines.join("\n"), "warning");
    return;
  }
  const matches = resolveSourceMatches(parsed.id, view.sources);
  if (matches.length === 0) {
    const lines = [
      `No wake source with id "${parsed.id}".`,
      `Discovered sources: ${listOrNone(discoveredSourceNames(view.sources))}`,
      "Next: if you edited or added a source, run /pretty-task-reload-sources; if a project source is awaiting trust, run /pretty-task-trust-source <path>.",
    ];
    appendDependencyFailures(lines, view.dependencies);
    ctx.ui.notify(lines.join("\n"), "warning");
    return;
  }
  if (parsed.listenSeconds === undefined) {
    const now = Date.now();
    const blocks = matches.map((source) => {
      const lines = formatWakeSourceDetail(source, scope.sessionId, now);
      if (source.state !== "found") lines.push(...nextStepsForSource(source));
      return lines.join("\n");
    });
    const lines = [blocks.join("\n\n")];
    appendDependencyFailures(lines, view.dependencies);
    const warned =
      matches.some((source) => source.exclusiveNotice !== undefined) ||
      matches.some((source) => source.state !== "found") ||
      view.dependencies.some((result) => !result.ok);
    ctx.ui.notify(lines.join("\n"), warned ? "warning" : "info");
    return;
  }
  let chosen: PanelWakeSource;
  if (matches.length === 1) {
    chosen = matches[0] as PanelWakeSource;
  } else {
    const loaded = matches.filter(
      (source) => source.state === "found" && source.sourceId !== undefined,
    );
    if (loaded.length !== 1) {
      const lines = [
        `Multiple wake sources match "${parsed.id}":`,
        ...matches.map(
          (source) =>
            `  ${sourceName(source)} [${source.layer}] ${wakeSourceStateText(source)}${source.file === undefined ? "" : ` (${source.file})`}`,
        ),
        "Refusing --listen: use the id of one loaded source.",
      ];
      appendDependencyFailures(lines, view.dependencies);
      ctx.ui.notify(lines.join("\n"), "warning");
      return;
    }
    chosen = loaded[0] as PanelWakeSource;
  }
  if (chosen.state !== "found" || chosen.sourceId === undefined) {
    const lines = refusalLines(
      `Cannot trial wake source "${sourceName(chosen)}"`,
      chosen,
      scope.sessionId,
    );
    appendDependencyFailures(lines, view.dependencies);
    ctx.ui.notify(lines.join("\n"), "warning");
    return;
  }
  let builtin: BuiltinWakeSource | undefined;
  if (chosen.layer === "builtin") {
    builtin = options.builtins?.find((entry) => entry.source.id === chosen.sourceId);
    if (builtin === undefined) {
      ctx.ui.notify(
        `Built-in wake source "${chosen.sourceId}" is not available for a trial in this session.`,
        "warning",
      );
      return;
    }
  }
  const notice = chosen.exclusiveNotice;
  ctx.ui.notify(
    notice === undefined ? TRIAL_WARNING : `${TRIAL_WARNING}\nNotice: ${notice}`,
    notice === undefined ? "info" : "warning",
  );
  const result = await runWakeSourceTrial({
    layer: chosen.layer,
    id: chosen.sourceId,
    ...(chosen.file === undefined ? {} : { file: chosen.file }),
    ...(builtin === undefined ? {} : { builtin: { source: builtin.source, dir: builtin.dir } }),
    agentDir: options.agentDir,
    durationMs: parsed.listenSeconds * 1000,
  });
  const lines = [formatTrialReport(result)];
  appendDependencyFailures(lines, view.dependencies);
  if (notice !== undefined) lines.push(`Notice: ${notice}`);
  const warned =
    notice !== undefined ||
    !result.ok ||
    result.end === "watch-failed" ||
    result.stopError !== undefined ||
    result.stopTimedOut;
  ctx.ui.notify(lines.join("\n"), warned ? "warning" : "info");
}

/** Register the wake-source commands with the `pretty-task-` prefix. */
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
  pi.registerCommand(TEST_SOURCE_COMMAND, {
    description:
      "Show one wake source without running it, or run watch() in a temporary context for a bounded trial",
    handler: async (args, ctx) => {
      await handleTestSource(args, ctx, options);
    },
  });
}
