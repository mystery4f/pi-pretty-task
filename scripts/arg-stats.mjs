#!/usr/bin/env node
/**
 * The defaulted-argument cost, counted on real sessions (issue #58).
 *
 * A parameter's default lives in code and, before this change, in a sentence of
 * its description. The model cannot see the code, so it either trusts the
 * sentence or spells the value out — and every spelled-out argument is output
 * tokens paid on every call that does not need it.
 *
 * This script answers one question offline, with no model call: for each
 * parameter the ticket declares a `default:` for, how many recorded calls passed
 * the argument anyway, and how many characters those arguments cost. A session
 * file is the only honest witness of what the model actually sent.
 *
 * Usage:
 *   node scripts/arg-stats.mjs                      # the last 10 days
 *   node scripts/arg-stats.mjs --days 30
 *   node scripts/arg-stats.mjs --since 2026-11-28T10:00:00Z
 *   node scripts/arg-stats.mjs --session 01a22      # path or id substring
 *   node scripts/arg-stats.mjs --json
 *
 * Only calls the model made directly are counted: a nested `tools.*` call inside
 * a codemode script never reaches the session record as its own entry.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const SESSION_ROOT = join(
  process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent"),
  "sessions",
);

/**
 * The parameters issue #58 gives a schema `default`. Each value here must equal
 * the one the code picks when the argument is absent, or the count is a lie.
 */
const DEFAULTS = [
  { tool: "pretty_task_bg_run", parameter: "shell", value: "default" },
  { tool: "pretty_task_bg_logs", parameter: "lines", value: 50 },
  { tool: "pretty_task_bg_logs", parameter: "timeoutSeconds", value: 10 },
  { tool: "pretty_task_bg_wait", parameter: "mode", value: "all" },
  { tool: "pretty_task_bg_wait", parameter: "timeoutSeconds", value: 60 },
  { tool: "pretty_task_bg_grep", parameter: "ignoreCase", value: true },
  { tool: "pretty_task_bg_grep", parameter: "maxMatches", value: 50 },
  { tool: "pretty_task_loop_create", parameter: "wakeOnFailure", value: true },
];

function parseArgs(argv) {
  const options = { days: 10, since: undefined, session: undefined, json: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const next = argv[index + 1];
    if (arg === "--json") options.json = true;
    else if (arg === "--days" && next !== undefined) {
      options.days = Number(next);
      index += 1;
    } else if (arg === "--since" && next !== undefined) {
      options.since = next;
      index += 1;
    } else if (arg === "--session" && next !== undefined) {
      options.session = next;
      index += 1;
    } else if (arg === "--help" || arg === "-h") {
      options.help = true;
    } else {
      throw new Error(`Unknown option ${arg}. See --help.`);
    }
  }
  return options;
}

function usage() {
  return [
    "node scripts/arg-stats.mjs [--days N] [--since ISO] [--session SUBSTRING] [--json]",
    "",
    `Counts, over the sessions in ${SESSION_ROOT}, how often a call passed an`,
    "argument whose value is the code's own default, and what those arguments cost.",
    "",
    "A parameter line reads: calls, defaulted, share, characters.",
  ].join("\n");
}

/** Every session file on disk, newest first. */
function sessionFiles(root) {
  const files = [];
  for (const project of readdirSync(root)) {
    const directory = join(root, project);
    let entries;
    try {
      if (!statSync(directory).isDirectory()) continue;
      entries = readdirSync(directory);
    } catch {
      continue;
    }
    for (const name of entries) {
      if (!name.endsWith(".jsonl")) continue;
      const file = join(directory, name);
      files.push({ file, project, mtimeMs: statSync(file).mtimeMs });
    }
  }
  return files.sort((left, right) => right.mtimeMs - left.mtimeMs);
}

function readSession(file) {
  const events = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (line.trim().length === 0) continue;
    try {
      events.push(JSON.parse(line));
    } catch {
      // A half-written last line is a crash, not a call: skip it and keep the rest.
    }
  }
  return events;
}

/** The session's own header: id and start time. */
function header(events) {
  const first = events.find((event) => event.type === "session");
  return { id: first?.id, startedAt: first?.timestamp };
}

/** The calls a session made, in order, with the arguments the model passed. */
function calls(events) {
  const found = [];
  for (const event of events) {
    if (event.type !== "message") continue;
    const message = event.message;
    if (message?.role !== "assistant" || !Array.isArray(message.content)) continue;
    for (const part of message.content) {
      if (part?.type !== "toolCall" && part?.type !== "tool_use") continue;
      found.push({
        name: part.name,
        arguments: part.arguments ?? {},
        timestamp: message.timestamp,
      });
    }
  }
  return found;
}

/** One argument as the model wrote it: `"lines":50` costs 11 characters. */
function argumentCost(parameter, value) {
  return `"${parameter}":${JSON.stringify(value)}`.length;
}
/**
 * A literal as a script spells it: quotes for text, a digit boundary for a number.
 * Without the boundary `50` would also match `500`, which is a different argument.
 */
function literalPattern(value) {
  if (typeof value === "string") return `["']${value}["']`;
  if (typeof value === "boolean") return String(value);
  return `${String(value)}(?![\\d.])`;
}

/**
 * How many times a codemode script passes a defaulted argument to this tool.
 *
 * The session records the outer `codemode` call and not the `tools.*` calls inside
 * it, so a nested call's arguments survive only as source text — and they cost the
 * same output tokens a direct call's would. In this project most of these calls
 * are nested, so leaving them out would measure the minority and call it a baseline.
 */
function nestedDefaulted(tool, parameter, value, code) {
  const pattern = new RegExp(
    `tools\\.${tool}\\(\\s*\\{[^)]{0,400}?\\b${parameter}\\s*:\\s*${literalPattern(value)}`,
    "g",
  );
  return code.match(pattern)?.length ?? 0;
}

function emptyRow(entry) {
  return { ...entry, calls: 0, defaulted: 0, characters: 0 };
}

function collect(options) {
  const since = options.since === undefined ? undefined : Date.parse(options.since);
  const cutoff =
    since ?? (Number.isFinite(options.days) ? Date.now() - options.days * 86_400_000 : undefined);
  const rows = new Map(
    DEFAULTS.map((entry) => [`${entry.tool}.${entry.parameter}`, emptyRow(entry)]),
  );
  const sessions = [];
  let toolCalls = 0;
  for (const { file, mtimeMs } of sessionFiles(SESSION_ROOT)) {
    if (cutoff !== undefined && mtimeMs < cutoff) continue;
    if (options.session !== undefined && !file.includes(options.session)) continue;
    const events = readSession(file);
    const own = header(events);
    if (own.id === undefined && options.session === undefined && events.length === 0) continue;
    sessions.push({ id: own.id, startedAt: own.startedAt, file });
    for (const call of calls(events)) {
      toolCalls += 1;
      for (const entry of DEFAULTS) {
        if (call.name !== entry.tool) continue;
        if (!Object.hasOwn(call.arguments, entry.parameter)) continue;
        const row = rows.get(`${entry.tool}.${entry.parameter}`);
        row.calls += 1;
        const value = call.arguments[entry.parameter];
        if (JSON.stringify(value) !== JSON.stringify(entry.value)) continue;
        row.defaulted += 1;
        row.characters += argumentCost(entry.parameter, value);
      }
      if (call.name !== "codemode" || typeof call.arguments.code !== "string") continue;
      for (const entry of DEFAULTS) {
        const found = nestedDefaulted(
          entry.tool,
          entry.parameter,
          entry.value,
          call.arguments.code,
        );
        if (found === 0) continue;
        const row = rows.get(`${entry.tool}.${entry.parameter}`);
        row.calls += found;
        row.defaulted += found;
        row.characters += found * argumentCost(entry.parameter, entry.value);
      }
    }
  }
  const list = [...rows.values()];
  return {
    sessionCount: sessions.length,
    toolCalls,
    rows: list,
    totals: {
      calls: list.reduce((sum, row) => sum + row.calls, 0),
      defaulted: list.reduce((sum, row) => sum + row.defaulted, 0),
      characters: list.reduce((sum, row) => sum + row.characters, 0),
    },
  };
}

function share(part, whole) {
  return whole === 0 ? "0%" : `${Math.round((part / whole) * 100)}%`;
}

function report(result) {
  const lines = [
    `sessions: ${result.sessionCount}, tool calls: ${result.toolCalls}`,
    "",
    "parameter                              calls  defaulted  share  characters",
  ];
  for (const row of result.rows) {
    const name = `${row.tool}.${row.parameter}`;
    lines.push(
      [
        name.padEnd(38),
        String(row.calls).padStart(5),
        String(row.defaulted).padStart(10),
        share(row.defaulted, row.calls).padStart(6),
        String(row.characters).padStart(11),
      ].join(" "),
    );
  }
  const { calls, defaulted, characters } = result.totals;
  lines.push(
    "",
    `total: ${calls} calls, ${defaulted} defaulted (${share(defaulted, calls)}), ${characters} characters`,
  );
  if (calls === 0) {
    lines.push(
      "",
      "No recorded call passed any of these arguments: either the sessions are older",
      "than the window, or the model already omits what it does not need.",
    );
  }
  return lines.join("\n");
}

const options = parseArgs(process.argv.slice(2));
if (options.help === true) {
  console.log(usage());
} else {
  const result = collect(options);
  console.log(options.json ? JSON.stringify(result, null, 2) : report(result));
}
