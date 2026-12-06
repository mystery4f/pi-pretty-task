/**
 * How much text this extension puts into a session before the model does anything.
 *
 * The tool schema travels with every request, so its cost is paid per request and
 * is invisible in the source: one sentence reads the same whether it is 40
 * characters or 400. This script measures what pi actually registers — the built
 * tool definitions, not the source text — so a wording change can be told apart
 * from a wording move.
 *
 * Run `npm run build` first; the script reads `dist/`, because a regex over the
 * source cannot follow a description that became a constant (issue #57).
 *
 * A tool that is still a draft is not registered yet, so `--draft <file>` measures
 * it from a JSON array of `{name, description, parameters}` — the shape a tool
 * would register — and `--draft-spec <file>` adds the usage-spec block that would
 * land with it. Both are errors when a field is missing: a draft that silently
 * measures short would make the budget look free (issue #60).
 *
 * Usage: node scripts/tool-text.mjs [--json] [--draft <file>] [--draft-spec <file>]
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DIST = join(ROOT, "dist");

if (!existsSync(join(DIST, "index.js"))) {
  console.error("dist/ is missing: run `npm run build` first, then re-run this script.");
  process.exit(1);
}

/** Import a built module by its path under `dist/`. */
async function load(relative) {
  return import(pathToFileURL(join(DIST, relative)).href);
}

const { TaskSessions } = await load("tasks/base/task-sessions.js");
const { ProcessTasks } = await load("tasks/process/process-tasks.js");
const { ChainTasks } = await load("tasks/chain/chain-tasks.js");
const { processTaskTools } = await load("tasks/process/tools.js");
const { LoopTasks } = await load("tasks/loop/loop-tasks.js");
const { loopTaskTools } = await load("tasks/loop/tools.js");
const { USAGE_SPEC } = await load("prompt/usage-spec.js");
const { defaultShortcuts } = await load("tasks/base/shortcut.js");

// Nothing is spawned and no file is read: the stores are only constructed so the
// tool factories have something to close over, exactly as pi does at load.
const sessions = new TaskSessions();
const processes = new ProcessTasks({ sessions });
const tools = [
  ...processTaskTools(
    processes,
    new ChainTasks({ sessions, processes: () => processes }),
    undefined,
    {
      // What a default install costs: the two keys the tool text names (ADR-0037).
      shortcuts: defaultShortcuts(process.platform),
    },
  ),
  ...loopTaskTools(new LoopTasks({ sessions })),
];

/** The sum of a parameter object's own `description` fields, at any depth. */
function parameterText(schema) {
  let total = 0;
  const seen = new Set();
  const walk = (node) => {
    if (node === null || typeof node !== "object" || seen.has(node)) return;
    seen.add(node);
    if (typeof node.description === "string") total += node.description.length;
    for (const value of Object.values(node)) walk(value);
  };
  walk(schema);
  return total;
}

/** One row per registered tool, measured the way pi carries it. */
function measure(tool) {
  const schema = JSON.stringify(tool.parameters);
  return {
    name: tool.name,
    description: tool.description.length,
    parameterText: parameterText(tool.parameters),
    schema: schema.length,
    total: tool.description.length + schema.length,
  };
}

const rows = tools.map((item) => measure(item));

/** An argument's value, or undefined when its flag is absent. */
function flag(name) {
  const index = process.argv.indexOf(name);
  if (index === -1) return undefined;
  const value = process.argv[index + 1];
  if (value === undefined || value.startsWith("--")) throw new Error(`${name} needs a file path`);
  return value;
}

/**
 * Read a draft file. The shape is what a tool would register, so a missing field
 * fails instead of measuring as zero — `undefined.length` would be a crash, but a
 * silent `?? ""` is the trap this refuses.
 */
async function draftRows(path) {
  const parsed = JSON.parse(await readFile(path, "utf8"));
  if (!Array.isArray(parsed))
    throw new Error(`${path}: expected a JSON array of {name, description, parameters}`);
  return parsed.map((entry, index) => {
    const where = `${path}[${String(index)}]`;
    if (entry === null || typeof entry !== "object")
      throw new Error(`${where}: expected an object`);
    const { name, description, parameters } = entry;
    if (typeof name !== "string" || name === "") throw new Error(`${where}: missing name`);
    if (typeof description !== "string" || description === "")
      throw new Error(`${where}: missing description`);
    if (parameters === null || typeof parameters !== "object")
      throw new Error(`${where}: missing parameters`);
    return measure({ name, description, parameters });
  });
}

let drafts;
let draftSpec;
try {
  const draftPath = flag("--draft");
  const draftSpecPath = flag("--draft-spec");
  drafts = draftPath === undefined ? [] : await draftRows(draftPath);
  if (draftSpecPath === undefined) {
    draftSpec = 0;
  } else {
    const text = await readFile(draftSpecPath, "utf8");
    if (text.trim() === "") throw new Error(`${draftSpecPath}: the draft spec is empty`);
    draftSpec = text.length;
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}

const sum = (list, pick) => list.reduce((total, row) => total + pick(row), 0);
const existing = sum(rows, (row) => row.total);
const draftTotal = sum(drafts, (row) => row.total);
const withDrafts = existing + draftTotal + USAGE_SPEC.length + draftSpec;

if (process.argv.includes("--json")) {
  console.log(
    JSON.stringify(
      {
        tools: rows,
        description: sum(rows, (row) => row.description),
        parameterText: sum(rows, (row) => row.parameterText),
        schema: sum(rows, (row) => row.schema),
        total: existing,
        spec: USAGE_SPEC.length,
        drafts,
        draftSpec,
        withDrafts,
      },
      null,
      2,
    ),
  );
} else {
  const pad = (value, width) => String(value).padStart(width);
  const line = (row) =>
    `${row.name.padEnd(34)}${pad(row.description, 6)}${pad(row.parameterText, 12)}${pad(row.schema, 9)}${pad(row.total, 9)}`;
  console.log("tool                                desc  param-text   schema    total");
  for (const row of rows) console.log(line(row));
  console.log(
    `${"TOTAL".padEnd(34)}${pad(
      sum(rows, (row) => row.description),
      6,
    )}${pad(
      sum(rows, (row) => row.parameterText),
      12,
    )}${pad(
      sum(rows, (row) => row.schema),
      9,
    )}${pad(existing, 9)}`,
  );
  if (drafts.length > 0) {
    console.log("\ndraft                               desc  param-text   schema    total");
    for (const row of drafts) console.log(line(row));
    console.log(`${"draft total".padEnd(34)}${"".padEnd(27)}${pad(draftTotal, 9)}`);
  }
  console.log(`\ninjected usage spec: ${String(USAGE_SPEC.length)} characters`);
  console.log(
    `prompt cost before the first call: ${String(existing + USAGE_SPEC.length)} characters`,
  );
  if (drafts.length > 0 || draftSpec > 0) {
    console.log(
      `drafts: ${String(draftTotal)} in ${String(drafts.length)} tool(s) + ${String(draftSpec)} spec = ${String(draftTotal + draftSpec)}`,
    );
    console.log(`prompt cost with drafts: ${String(withDrafts)} characters`);
  }
}
