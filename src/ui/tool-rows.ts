/**
 * The call row every `pretty_task_*` tool draws.
 *
 * One grammar for all eleven tools so a call reads the same wherever it appears
 * (ADR-0047): the brand mark, a bold verb and name, the call's explicit flags,
 * then the command or prompt it carries. Nothing here depends on a result — the
 * result hangs off the call in the same row, drawn by `renderResult`.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import type { Theme, ThemeColor } from "@earendil-works/pi-coding-agent";
import { type Component, Text } from "@earendil-works/pi-tui";
import { formatBytes, formatDuration } from "../tasks/base/format.js";
import type { TaskStatus } from "../tasks/base/task.js";
import { STATUS_COLOUR } from "./status-colour.js";

/** Every tool this extension registers, by the name the model sees. */
export type PrettyToolName =
  | "pretty_task_bg_run"
  | "pretty_task_bg_status"
  | "pretty_task_bg_logs"
  | "pretty_task_bg_wait"
  | "pretty_task_bg_grep"
  | "pretty_task_bg_kill"
  | "pretty_task_loop_create"
  | "pretty_task_loop_list"
  | "pretty_task_loop_update"
  | "pretty_task_loop_fire"
  | "pretty_task_loop_create_event"
  | "pretty_task_loop_listen"
  | "pretty_task_loop_unlisten"
  | "pretty_task_loop_delete"
  | "pretty_task_wake_detail"
  | "pretty_task_wake_sources";

/** What one call row says before it is painted. */
interface CallParts {
  readonly verb: string;
  readonly name?: string;
  /** Explicit call flags, in the order they read best. */
  readonly chips: readonly string[];
  /** The command, prompt or template the call carries, on its own line. */
  readonly body?: string;
  /** The glyph introducing the body: `$` for a command, `✎` for a prompt. */
  readonly bodyGlyph?: "$" | "✎" | "⟳";
}

function valueText(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

function valueNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function seconds(value: unknown): string | undefined {
  const parsed = valueNumber(value);
  return parsed === undefined ? undefined : `${String(parsed)}s`;
}

function flag(value: unknown): boolean {
  return value === true;
}

/** A body line only when the call carries one; partial arguments render as no line. */
function withBody(
  parts: Omit<CallParts, "body" | "bodyGlyph">,
  text: string | undefined,
  glyph: "$" | "✎" | "⟳",
): CallParts {
  return text === undefined ? parts : { ...parts, body: text, bodyGlyph: glyph };
}

function runParts(args: Record<string, unknown>): CallParts {
  const chips: string[] = [];
  const wait = flag(args.wait);
  const waitSeconds = seconds(args.waitSeconds);
  if (wait) chips.push(waitSeconds === undefined ? "wait" : `wait ${waitSeconds}`);
  const after = valueText(args.after);
  if (after !== undefined) chips.push(`after ${after}`);
  const timeout = seconds(args.timeoutSeconds);
  if (timeout !== undefined) chips.push(`timeout ${timeout}`);
  const shell = valueText(args.shell);
  if (shell !== undefined && shell !== "default") chips.push(`shell ${shell}`);
  const onReload = valueText(args.onReload);
  if (onReload !== undefined && onReload !== "handover") chips.push(`on reload ${onReload}`);

  const name = valueText(args.name);
  const parts: Omit<CallParts, "body" | "bodyGlyph"> = {
    verb: "bg run",
    ...(name === undefined ? {} : { name }),
    chips,
  };
  const command = valueText(args.command);
  if (command !== undefined) return withBody(parts, command, "$");
  const template = valueText(args.template);
  return withBody(parts, template, "⟳");
}

/** Each tool's own reading of its arguments; one branch per tool name. */
function partsFor(tool: PrettyToolName, args: Record<string, unknown>): CallParts {
  switch (tool) {
    case "pretty_task_bg_run":
      return runParts(args);
    case "pretty_task_bg_status": {
      const id = valueText(args.id);
      return {
        verb: "bg status",
        name: id ?? "all",
        chips: flag(args.full) ? ["full"] : [],
      };
    }
    case "pretty_task_bg_logs": {
      const id = valueText(args.id) ?? "?";
      const chips: string[] = [];
      if (flag(args.follow)) {
        const timeout = seconds(args.timeoutSeconds);
        chips.push(timeout === undefined ? "follow" : `follow ${timeout}`);
      } else if (flag(args.full)) {
        chips.push("full");
      } else {
        const lines = valueNumber(args.lines);
        if (lines !== undefined) chips.push(`last ${String(lines)} lines`);
      }
      return { verb: "bg logs", name: id, chips };
    }
    case "pretty_task_bg_wait": {
      const ids = Array.isArray(args.ids) ? args.ids.map(valueText).filter(Boolean) : [];
      const chips: string[] = [];
      const mode = valueText(args.mode);
      if (mode !== undefined) chips.push(mode);
      const timeout = seconds(args.timeoutSeconds);
      if (timeout !== undefined) chips.push(timeout);
      return { verb: "bg wait", name: ids.join(", ") || "?", chips };
    }
    case "pretty_task_bg_grep": {
      const id = valueText(args.id) ?? "?";
      const pattern = valueText(args.pattern);
      const chips: string[] = [];
      if (pattern !== undefined) chips.push(`"${pattern}"`);
      if (args.ignoreCase === false) chips.push("case sensitive");
      const maxMatches = valueNumber(args.maxMatches);
      if (maxMatches !== undefined) chips.push(`max ${String(maxMatches)}`);
      return { verb: "bg grep", name: id, chips };
    }
    case "pretty_task_bg_kill":
      return { verb: "bg kill", name: valueText(args.id) ?? "?", chips: [] };
    case "pretty_task_loop_create": {
      const chips: string[] = [];
      const schedule = valueText(args.schedule);
      if (schedule !== undefined) chips.push(schedule);
      if (args.wakeOnFailure === false) chips.push("quiet on failure");
      const maxFires = valueNumber(args.maxFires);
      if (maxFires !== undefined) chips.push(`max ${String(maxFires)}`);
      const expiresIn = valueText(args.expiresIn);
      if (expiresIn !== undefined) chips.push(`expires ${expiresIn}`);
      const name = valueText(args.name);
      const parts: Omit<CallParts, "body" | "bodyGlyph"> = {
        verb: "loop create",
        ...(name === undefined ? {} : { name }),
        chips,
      };
      const prompt = valueText(args.prompt);
      if (prompt !== undefined) return withBody(parts, prompt, "✎");
      return withBody(parts, valueText(args.command), "$");
    }
    case "pretty_task_loop_create_event": {
      const source = valueText(args.source) ?? "?";
      const chips: string[] = [];
      const maxFires = valueNumber(args.maxFires);
      if (maxFires !== undefined) chips.push(`max ${String(maxFires)}`);
      const expiresIn = valueText(args.expiresIn);
      if (expiresIn !== undefined) chips.push(`expires ${expiresIn}`);
      const name = valueText(args.name);
      const parts: Omit<CallParts, "body" | "bodyGlyph"> = {
        verb: "loop create event",
        name: source,
        chips: name === undefined ? chips : [name, ...chips],
      };
      const prompt = valueText(args.prompt);
      return prompt === undefined ? parts : withBody(parts, prompt, "✎");
    }
    case "pretty_task_loop_listen":
      return { verb: "loop listen", name: valueText(args.id) ?? "?", chips: [] };
    case "pretty_task_loop_unlisten":
      return { verb: "loop unlisten", name: valueText(args.id) ?? "?", chips: [] };
    case "pretty_task_loop_list":
      return { verb: "loop list", name: valueText(args.id) ?? "all", chips: [] };
    case "pretty_task_loop_update": {
      const chips: string[] = [];
      const action = valueText(args.action);
      if (action !== undefined) chips.push(action);
      const schedule = valueText(args.schedule);
      if (schedule !== undefined) chips.push(schedule);
      const parts: Omit<CallParts, "body" | "bodyGlyph"> = {
        verb: "loop update",
        name: valueText(args.id) ?? "?",
        chips,
      };
      return withBody(parts, valueText(args.prompt), "✎");
    }
    case "pretty_task_loop_fire":
      return { verb: "loop fire", name: valueText(args.id) ?? "?", chips: [] };
    case "pretty_task_loop_delete":
      return { verb: "loop delete", name: valueText(args.id) ?? "?", chips: [] };
    case "pretty_task_wake_detail": {
      const key = valueText(args.key);
      return {
        verb: "wake detail",
        name: valueText(args.source) ?? "?",
        chips: key === undefined ? [] : [key],
      };
    }
    case "pretty_task_wake_sources":
      return { verb: "wake sources", chips: [] };
  }
}

/** Paint one call row: brand, verb, name, flags, then the body line. */
export function describeCall(tool: PrettyToolName, rawArgs: unknown, theme: Theme): string {
  const args =
    typeof rawArgs === "object" && rawArgs !== null ? (rawArgs as Record<string, unknown>) : {};
  const parts = partsFor(tool, args);
  let head = `${theme.fg("accent", "▣")} ${theme.bold(parts.verb)}`;
  if (parts.name !== undefined) head += `  ${theme.bold(parts.name)}`;
  if (parts.chips.length > 0) head += ` ${theme.fg("text", `· ${parts.chips.join(" · ")}`)}`;
  const lines = [head];
  if (parts.body !== undefined) {
    lines.push(`  ${theme.fg("text", `${parts.bodyGlyph ?? "$"} ${parts.body}`)}`);
  }
  return lines.join("\n");
}

/** The slice of pi's render context a row reads; typed here so the package need not export it. */
interface RenderContext {
  readonly lastComponent: Component | undefined;
}

/** The shape of a tool result a row reads; pi's own type carries more. */
interface ToolResultLike {
  readonly content?: readonly { readonly type?: string; readonly text?: string }[];
  readonly details?: unknown;
}

/** The `renderCall` every pretty_task tool shares. */
export function renderToolCall(tool: PrettyToolName) {
  return (args: unknown, theme: Theme, context: RenderContext): Text => {
    const component =
      context.lastComponent instanceof Text ? context.lastComponent : new Text("", 0, 0);
    component.setText(describeCall(tool, args, theme));
    return component;
  };
}

/** What one result row says before it is painted. */
interface ResultParts {
  readonly label: string;
  readonly colour: ThemeColor;
  readonly id?: string;
  readonly meta: string[];
  /** Where a clipped body keeps its lines: logs read newest-last, reports from the top. */
  readonly keep: "head" | "tail";
}

/** A result body keeps this many lines while collapsed; expanding shows the rest. */
export const RESULT_PREVIEW_LINES = 8;

function recordOf(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

function arrayOf(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}

function statusColour(status: string): ThemeColor {
  return status in STATUS_COLOUR ? STATUS_COLOUR[status as TaskStatus] : "muted";
}

/** The facts a finished task row shows after its name, each only when the record has it. */
function taskMeta(details: Record<string, unknown>): string[] {
  const meta: string[] = [];
  const elapsed = valueNumber(details.elapsedMs);
  if (elapsed !== undefined) meta.push(formatDuration(elapsed));
  const exitCode = valueNumber(details.exitCode);
  if (exitCode !== undefined) meta.push(`exit ${String(exitCode)}`);
  const killReason = valueText(details.killReason);
  if (killReason !== undefined) meta.push(`kill ${killReason}`);
  const error = valueText(details.error);
  if (error !== undefined) meta.push(error);
  const outputBytes = valueNumber(details.outputBytes);
  if (outputBytes !== undefined && outputBytes > 0 && elapsed !== undefined)
    meta.push(formatBytes(outputBytes));
  return meta;
}

function taskParts(details: Record<string, unknown>, label?: string): ResultParts | undefined {
  const status = valueText(details.status);
  if (status === undefined) return undefined;
  const id = valueText(details.id);
  return {
    label: label ?? status,
    colour: statusColour(status),
    ...(id === undefined ? {} : { id }),
    meta: taskMeta(details),
    keep: "head",
  };
}

function loopParts(
  details: Record<string, unknown>,
  label: string,
  colour: ThemeColor,
  meta: readonly string[] = [],
): ResultParts {
  const schedule = valueText(details.schedule);
  return {
    label,
    colour,
    ...(valueText(details.id) === undefined ? {} : { id: valueText(details.id) }),
    meta: schedule === undefined ? [...meta] : [schedule, ...meta],
    keep: "head",
  };
}

/** Each tool's own reading of its result; one branch per tool name. */
function resultParts(
  tool: PrettyToolName,
  details: Record<string, unknown>,
): ResultParts | undefined {
  switch (tool) {
    case "pretty_task_bg_run": {
      const chainId = valueText(details.chainId);
      if (chainId !== undefined) {
        const position = valueNumber(details.position);
        return {
          label: "queued",
          colour: "muted",
          id: chainId,
          meta: position === undefined ? [] : [`position ${String(position)}`],
          keep: "head",
        };
      }
      const parts = taskParts(details);
      if (parts === undefined) return undefined;
      if (details.waited === false) parts.meta.push("still running");
      return parts;
    }
    case "pretty_task_bg_status": {
      const tasks = arrayOf(details.tasks);
      if (Array.isArray(details.tasks)) {
        return { label: `${String(tasks.length)} tasks`, colour: "muted", meta: [], keep: "head" };
      }
      return valueText(details.status) === undefined ? undefined : taskParts(details);
    }
    case "pretty_task_bg_logs": {
      const parts = taskParts(details);
      if (parts === undefined) return undefined;
      if (details.follow === true) {
        const delta = valueNumber(details.deltaBytes);
        parts.meta.push(delta === undefined ? "follow" : `+${formatBytes(delta)}`);
        if (details.finished === true) parts.meta.push("finished");
        if (details.timedOut === true) parts.meta.push("no new output");
        return { ...parts, keep: "tail" };
      }
      const lines = valueNumber(details.lines);
      if (lines !== undefined)
        parts.meta.push(`last ${String(lines)} line${lines === 1 ? "" : "s"}`);
      if (details.truncated === true) parts.meta.push("truncated");
      return { ...parts, keep: "tail" };
    }
    case "pretty_task_bg_wait": {
      const tasks = arrayOf(details.tasks);
      const waited = tasks.filter((item) => recordOf(item).waited === true).length;
      const mode = valueText(details.mode);
      const endedId = valueText(details.firstEndedId);
      return {
        label: `${String(waited)}/${String(tasks.length)} ended`,
        colour: waited > 0 ? "success" : "muted",
        ...(endedId === undefined ? {} : { id: endedId }),
        meta: mode === undefined ? [] : [mode],
        keep: "head",
      };
    }
    case "pretty_task_bg_grep": {
      const matches = valueNumber(details.matches) ?? 0;
      const total = valueNumber(details.total) ?? 0;
      const meta: string[] = [];
      if (total > matches) meta.push(`${String(total)} found`);
      const scanned = valueNumber(details.scannedLines);
      if (scanned !== undefined) meta.push(`${String(scanned)} lines scanned`);
      return {
        label: `${String(matches)} match${matches === 1 ? "" : "es"}`,
        colour: matches > 0 ? "success" : "muted",
        ...(valueText(details.id) === undefined ? {} : { id: valueText(details.id) }),
        meta,
        keep: "head",
      };
    }
    case "pretty_task_bg_kill": {
      const parts = taskParts(details);
      if (parts === undefined) return undefined;
      const outcome = valueText(details.stopOutcome);
      if (outcome !== undefined && outcome !== details.status) parts.meta.push(outcome);
      return parts;
    }
    case "pretty_task_loop_create":
      return loopParts(details, "created", "success");
    case "pretty_task_loop_list": {
      const loops = arrayOf(details.loops);
      if (Array.isArray(details.loops)) {
        return { label: `${String(loops.length)} loops`, colour: "muted", meta: [], keep: "head" };
      }
      return valueText(details.status) === undefined ? undefined : taskParts(details);
    }
    case "pretty_task_loop_update": {
      const action = valueText(details.action);
      const status = valueText(details.status);
      return loopParts(
        details,
        action ?? "updated",
        status === undefined ? "accent" : statusColour(status),
        status === undefined ? [] : [status],
      );
    }
    case "pretty_task_loop_fire":
      return loopParts(details, "fired", "success");
    case "pretty_task_loop_create_event":
      return loopParts(details, "created", "success");
    case "pretty_task_loop_listen":
      return loopParts(details, "listening", "success");
    case "pretty_task_loop_unlisten":
      return loopParts(details, "stopped", "muted");
    case "pretty_task_loop_delete":
      return loopParts(details, "deleted", "success");
    case "pretty_task_wake_detail": {
      const source = valueText(details.source);
      const key = valueText(details.key);
      if (source === undefined && key === undefined) return undefined;
      const meta: string[] = [];
      if (key !== undefined) meta.push(key);
      if (details.truncated === true) meta.push("truncated");
      return {
        label: "detail",
        colour: "muted",
        ...(source === undefined ? {} : { id: source }),
        meta,
        keep: "head",
      };
    }
    case "pretty_task_wake_sources": {
      const count = valueNumber(details.count);
      return {
        label: count === undefined ? "sources" : `${String(count)} sources`,
        colour: "muted",
        meta: [],
        keep: "head",
      };
    }
  }
}

/** The tool's own text answer, trimmed; the row draws the facts, the body keeps the words. */
function resultBody(
  result: ToolResultLike,
  details: Record<string, unknown>,
  expanded: boolean,
  keep: "head" | "tail",
): string {
  // A task that ended already carries its output tail in the record; drawing that
  // instead of the whole tool answer keeps the row about the output, not the receipt.
  const recordedTail = details.outputTail;
  const text =
    typeof recordedTail === "string"
      ? recordedTail.trim()
      : (result.content ?? [])
          .filter((item) => item.type === "text")
          .map((item) => item.text ?? "")
          .join("\n")
          .trim();
  if (text.length === 0) return "";
  const all = text.split("\n");
  if (expanded || all.length <= RESULT_PREVIEW_LINES) return text;
  const shown =
    keep === "tail" ? all.slice(-RESULT_PREVIEW_LINES) : all.slice(0, RESULT_PREVIEW_LINES);
  return [...shown, `… ${String(all.length - shown.length)} more lines`].join("\n");
}

/** Paint one result: the branch and its facts, then the tool's answer indented below. */
function paintResult(parts: ResultParts | undefined, body: string, theme: Theme): string {
  const branch = theme.fg("borderAccent", "└");
  if (parts === undefined) {
    const first = body.split("\n").find((line) => line.trim().length > 0) ?? "no result";
    return `  ${branch} ${theme.fg("error", `! ${first}`)}`;
  }
  // Neutral labels sit on the tool background too, where `muted` loses contrast.
  const labelColour = parts.colour === "muted" ? "text" : parts.colour;
  const head = [`  ${branch} ${theme.bold(theme.fg(labelColour, `● ${parts.label}`))}`];
  if (parts.id !== undefined) head.push(theme.fg("text", parts.id));
  for (const item of parts.meta) head.push(theme.fg("text", item));
  const lines = [head.join("  ")];
  if (body.length > 0) {
    for (const line of body.split("\n")) lines.push(`      ${theme.fg("text", line)}`);
  }
  return lines.join("\n");
}

/** Paint one result row without a render context; exported for previews and tests. */
export function describeResult(
  tool: PrettyToolName,
  result: ToolResultLike,
  theme: Theme,
  expanded = false,
): string {
  const details = recordOf(result.details);
  const parts = resultParts(tool, details);
  return paintResult(parts, resultBody(result, details, expanded, parts?.keep ?? "head"), theme);
}

/** The `renderResult` every pretty_task tool shares. */
export function renderToolResult(tool: PrettyToolName) {
  return (
    result: ToolResultLike,
    options: { readonly expanded: boolean },
    theme: Theme,
    context: RenderContext,
  ): Text => {
    const component =
      context.lastComponent instanceof Text ? context.lastComponent : new Text("", 0, 0);
    component.setText(describeResult(tool, result, theme, options.expanded));
    return component;
  };
}
