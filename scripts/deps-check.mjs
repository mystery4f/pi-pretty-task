/**
 * Assert that this directory compiles against the toolchain CI installs.
 *
 * Why this exists: on 2026-12-11 a caret range let this machine install
 * `@earendil-works/pi-tui` 1.9.1 while `package-lock.json` — and therefore CI —
 * held 1.5.2. The two type surfaces disagree (`render()` returns
 * `readonly string[]` in 1.9.1, `string[]` in 1.5.2), so `npm run check` was
 * green here and red on both CI runners five minutes later, after a release
 * had already been cut from that commit. `npm run verify` did not look at
 * installed versions, so nothing local could have caught it.
 *
 * Three assertions, cheapest first: every devDependency is an exact version
 * (a range is what floats), the lock root agrees with `package.json`, and the
 * installed copy equals the locked one. No network: it reads the three files
 * npm already wrote.
 *
 * Usage: node scripts/deps-check.mjs
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = process.cwd();
const EXACT = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

/** Read one JSON file, naming the path when it is missing or malformed. */
function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    console.error(`deps: cannot read ${path}: ${error.message}`);
    process.exit(2);
  }
}

const pkg = readJson(join(ROOT, "package.json"));
const lock = readJson(join(ROOT, "package-lock.json"));
const devDeps = pkg.devDependencies ?? {};
const lockRoot = lock.packages?.[""]?.devDependencies ?? {};
const problems = [];

for (const [name, spec] of Object.entries(devDeps)) {
  if (!EXACT.test(spec))
    problems.push(
      `${name}: "${spec}" is a range; CI resolves it from the lock while this machine resolves the newest match`,
    );

  const locked = lock.packages?.[`node_modules/${name}`]?.version;
  if (locked === undefined) {
    problems.push(`${name}: missing from package-lock.json`);
    continue;
  }
  if (lockRoot[name] !== spec)
    problems.push(
      `${name}: package.json requires "${spec}", the lock root requires "${lockRoot[name] ?? "nothing"}"`,
    );

  let installed;
  try {
    installed = readJson(join(ROOT, "node_modules", name, "package.json")).version;
  } catch {
    problems.push(`${name}: not installed`);
    continue;
  }
  if (installed !== locked) problems.push(`${name}: installed ${installed}, locked ${locked}`);
}

if (problems.length > 0) {
  for (const problem of problems) console.error(`deps: ${problem}`);
  console.error(
    "deps: install the locked versions with `npm install --package-lock=false --no-save`, then run the gates again.",
  );
  process.exit(1);
}

console.log(`deps: ${Object.keys(devDeps).length} devDependencies equal the lock`);
