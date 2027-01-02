/**
 * Rewrite the settings key table in `docs/configuration.md` from
 * `src/config/pretty-task.schema.json`.
 *
 * The schema is the only owner of the settings keys (ADR-0079, ADR-0080); the
 * prose docs keep one generated table between two markers so a count or default
 * cannot drift. `test/unit/settings-schema.test.ts` spawns this script with
 * `--check`, and `--check` exits 1 when the table is stale.
 *
 * Usage: node scripts/sync-settings-table.mjs [--check]
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readSettingsSchema } from "@mystery4f/pi-settings";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCHEMA_FILE = join(ROOT, "src", "config", "pretty-task.schema.json");
const CONFIG_DOC = join(ROOT, "docs", "configuration.md");

const BLOCK = /<!-- settings-table:start -->\n([\s\S]*?)\n<!-- settings-table:end -->/u;

const schemaDocument = JSON.parse(await readFile(SCHEMA_FILE, "utf8"));
const schema = readSettingsSchema(schemaDocument.properties.settings, {
  controls: ["shortcut"],
});
const groupTitles = new Map(schema.groups.map((group) => [group.id, group.title]));

/** Escape a cell so a value cannot break the markdown table. */
function cell(value) {
  return String(value).replaceAll("|", "\\|").replaceAll("\n", " ");
}

function code(value) {
  return `\`${cell(value)}\``;
}

function allowedText(leaf) {
  if (leaf.values !== undefined) return leaf.values.map((value) => code(value)).join(" / ");
  const type = leaf.schema.type;
  if (type === "boolean") return "true、false";
  if (type === "integer" || type === "number") {
    const { minimum, maximum } = leaf.schema;
    if (minimum !== undefined && maximum !== undefined) return `整数 ${minimum}–${maximum}`;
    if (minimum !== undefined) return `整数 ≥ ${minimum}`;
    if (maximum !== undefined) return `整数 ≤ ${maximum}`;
    return "整数";
  }
  if (type === "string") return "字符串";
  return "—";
}

function platformText(leaf) {
  if (leaf.platform === undefined) return "全部";
  return leaf.platform === "win32" ? "Windows" : "POSIX";
}

function renderTable() {
  const lines = [
    "| 键 | 分组 | 环境变量 | 平台 | 取值 | 默认 | 改后 |",
    "| --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const leaf of schema.leaves) {
    const group = groupTitles.get(leaf.group) ?? leaf.group;
    const env = leaf.env === undefined ? "—" : code(leaf.env);
    const fallback = leaf.default === undefined ? "—" : code(JSON.stringify(leaf.default));
    const reload = leaf.reload ? "需 `/reload`" : "立即";
    lines.push(
      `| ${code(`settings.${leaf.key}`)} | ${cell(group)} | ${env} | ${platformText(leaf)} | ${allowedText(leaf)} | ${fallback} | ${reload} |`,
    );
  }
  return lines.join("\n");
}

const markdown = await readFile(CONFIG_DOC, "utf8");
const match = BLOCK.exec(markdown);
if (match === null) {
  console.error(
    "docs/configuration.md is missing the `<!-- settings-table:start -->` / `<!-- settings-table:end -->` markers.",
  );
  process.exit(1);
}

const table = renderTable();
const next = markdown.replace(BLOCK, () => {
  const block = `<!-- settings-table:start -->\n${table}\n<!-- settings-table:end -->`;
  return block;
});
const check = process.argv.includes("--check");

if (next === markdown) {
  console.log(
    `docs/configuration.md settings table is up to date (${schema.leaves.length} leaves).`,
  );
  process.exit(0);
}

if (check) {
  console.error(
    `docs/configuration.md settings table is stale (${schema.leaves.length} leaves in schema): run \`npm run sync-settings-table\`.`,
  );
  process.exit(1);
}

await writeFile(CONFIG_DOC, next, "utf8");
console.log(
  `rewrote the settings table in docs/configuration.md (${schema.leaves.length} leaves).`,
);
