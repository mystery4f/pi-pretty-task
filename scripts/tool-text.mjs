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
 * Usage: node scripts/tool-text.mjs [--json]
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { existsSync } from "node:fs";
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

// Nothing is spawned and no file is read: the stores are only constructed so the
// tool factories have something to close over, exactly as pi does at load.
const sessions = new TaskSessions();
const processes = new ProcessTasks({ sessions });
const tools = [
  ...processTaskTools(processes, new ChainTasks({ sessions, processes: () => processes })),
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

const rows = tools.map((tool) => {
  const schema = JSON.stringify(tool.parameters);
  return {
    name: tool.name,
    description: tool.description.length,
    parameterText: parameterText(tool.parameters),
    schema: schema.length,
    total: tool.description.length + schema.length,
  };
});

const sum = (pick) => rows.reduce((total, row) => total + pick(row), 0);

if (process.argv.includes("--json")) {
  console.log(
    JSON.stringify(
      {
        tools: rows,
        description: sum((row) => row.description),
        parameterText: sum((row) => row.parameterText),
        schema: sum((row) => row.schema),
        total: sum((row) => row.total),
        spec: USAGE_SPEC.length,
      },
      null,
      2,
    ),
  );
} else {
  const pad = (value, width) => String(value).padStart(width);
  console.log("tool                                desc  param-text   schema    total");
  for (const row of rows) {
    console.log(
      `${row.name.padEnd(34)}${pad(row.description, 6)}${pad(row.parameterText, 12)}${pad(row.schema, 9)}${pad(row.total, 9)}`,
    );
  }
  console.log(
    `${"TOTAL".padEnd(34)}${pad(
      sum((row) => row.description),
      6,
    )}${pad(
      sum((row) => row.parameterText),
      12,
    )}${pad(
      sum((row) => row.schema),
      9,
    )}${pad(
      sum((row) => row.total),
      9,
    )}`,
  );
  console.log(`\ninjected usage spec: ${USAGE_SPEC.length} characters`);
  console.log(
    `prompt cost before the first call: ${sum((row) => row.total) + USAGE_SPEC.length} characters`,
  );
}
