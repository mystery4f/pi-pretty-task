/**
 * Run every gate in order, stop at the first failure, and name it.
 *
 * `check && lint && test` hides which half failed: the output is long and the
 * exit code belongs to whatever ran last, so a red typecheck reads as green the
 * moment a step after it prints 0. This runs one gate at a time, and the code
 * it exits with is the failing gate's own.
 *
 * Nothing here is piped, so `node scripts/verify.mjs; echo $?` is the answer.
 *
 * Usage: node scripts/verify.mjs [gate…]   (default: check lint test)
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { spawnSync } from "node:child_process";

/** The gates, in the order a failure is cheapest to fix first. */
const GATES = ["deps", "check", "lint", "test"];

const wanted = process.argv.slice(2).filter((argument) => !argument.startsWith("-"));
const gates = wanted.length > 0 ? wanted : GATES;

for (const gate of gates) {
  if (!GATES.includes(gate)) {
    console.error(`unknown gate: ${gate} (known: ${GATES.join(", ")})`);
    process.exit(2);
  }
}

/**
 * Run one gate. Windows finds `npm` only through `cmd.exe`, so it names the
 * shell itself instead of asking spawn to do it — the same `cmd.exe /d /s /c`
 * shape the supervisor spawns children with. `gate` comes from GATES, so the
 * command string holds no user input.
 */
function runGate(gate) {
  const line = `npm run ${gate} --silent`;
  if (process.platform === "win32") {
    return spawnSync("cmd.exe", ["/d", "/s", "/c", line], {
      stdio: "inherit",
      windowsVerbatimArguments: true,
    });
  }
  return spawnSync("npm", ["run", gate, "--silent"], { stdio: "inherit" });
}

for (const gate of gates) {
  process.stdout.write(`\n==> ${gate}\n`);
  const result = runGate(gate);
  if (result.error !== undefined) {
    console.error(`\n${gate} could not start: ${result.error.message}`);
    process.exit(1);
  }
  if (result.status !== 0) {
    const code =
      result.status === null
        ? `signal ${String(result.signal)}`
        : `exit code ${String(result.status)}`;
    console.error(`\n${gate} failed (${code}); stopped there.`);
    process.exit(result.status ?? 1);
  }
}

process.stdout.write(`\nall gates passed: ${gates.join(", ")}\n`);
