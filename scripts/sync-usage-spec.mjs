/**
 * Rewrite the review copy of the usage spec in `AGENTS.md` from the constant the
 * extension actually ships.
 *
 * The text has two homes and one owner: `src/prompt/usage-spec.ts` is what reaches
 * the prompt, and `AGENTS.md` keeps the same text between two markers so the whole
 * spec can be read and reviewed as one thing. `test/unit/usage-spec.test.ts` fails
 * when they disagree, which is the guardrail; this script is the way to fix the
 * disagreement without copying the block by hand.
 *
 * Run `npm run build` first: the script reads `dist/`, because the shipped text is
 * a module constant and the source is a template literal.
 *
 * Usage: node scripts/sync-usage-spec.mjs
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DIST = join(ROOT, "dist");
const AGENTS_MD = join(ROOT, "AGENTS.md");

if (!existsSync(join(DIST, "prompt", "usage-spec.js"))) {
  console.error("dist/ is missing: run `npm run build` first, then re-run this script.");
  process.exit(1);
}

const { USAGE_SPEC } = await import(pathToFileURL(join(DIST, "prompt", "usage-spec.js")).href);

/** The same markers the unit test reads, so the two cannot drift into two shapes. */
const BLOCK = /<!-- usage-spec:start -->\n```text\n([\s\S]*?)\n```\n<!-- usage-spec:end -->/u;

const markdown = await readFile(AGENTS_MD, "utf8");
if (!BLOCK.test(markdown)) {
  console.error("the usage spec block is not in AGENTS.md: nothing to rewrite.");
  process.exit(1);
}

const next = markdown.replace(
  BLOCK,
  () => `<!-- usage-spec:start -->\n\`\`\`text\n${USAGE_SPEC}\n\`\`\`\n<!-- usage-spec:end -->`,
);

if (next === markdown) {
  console.log(`AGENTS.md already carries the spec (${USAGE_SPEC.length} characters).`);
  process.exit(0);
}

await writeFile(AGENTS_MD, next, "utf8");
console.log(`rewrote the usage spec block in AGENTS.md (${USAGE_SPEC.length} characters).`);
