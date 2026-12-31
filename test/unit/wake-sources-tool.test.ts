/**
 * `pretty_task_wake_sources` (#107): the model-facing inventory reuses the
 * panel's source view, lists every discovery state with its next step, and
 * stays read-only — no import, no watch, no state or presence writes.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  projectWakeSourcesDirectory,
  readWakePresence,
  sourceStatePath,
  userWakeSourcesDirectory,
  writeWakePresence,
} from "../../src/sources/index.js";
import { createHarness, resultText } from "../support/extension-harness.js";
import { makeTempDir } from "../support/processes.js";

const cleanup: Array<() => Promise<void>> = [];
const markers: string[] = [];

afterEach(async () => {
  for (const key of markers.splice(0)) {
    delete (globalThis as Record<string, unknown>)[key];
  }
  while (cleanup.length > 0) await cleanup.pop()?.();
});

interface TestScope {
  readonly projectDir: string;
  readonly agentDir: string;
  readonly turn: { readonly cwd: string; readonly sessionId: string };
  readonly markerKey: string;
  events(): string[];
}

async function setup(): Promise<TestScope> {
  const root = await makeTempDir();
  cleanup.push(() => root.dispose());
  const projectDir = join(root.path, "project");
  const agentDir = join(root.path, "agent");
  await mkdir(userWakeSourcesDirectory(agentDir), { recursive: true });
  await mkdir(projectWakeSourcesDirectory(projectDir), { recursive: true });
  const markerKey = `__piPrettyTaskWakeSourcesTool_${String(Math.random()).slice(2)}`;
  (globalThis as Record<string, unknown>)[markerKey] = [];
  markers.push(markerKey);
  return {
    projectDir,
    agentDir,
    turn: { cwd: projectDir, sessionId: "s1" },
    markerKey,
    events: () => (globalThis as Record<string, unknown>)[markerKey] as string[],
  };
}

const userFile = (scope: TestScope, name: string) =>
  join(userWakeSourcesDirectory(scope.agentDir), name);
const projectFile = (scope: TestScope, name: string) =>
  join(projectWakeSourcesDirectory(scope.projectDir), name);

async function start(scope: TestScope) {
  const harness = createHarness(scope.turn, {
    agentDir: scope.agentDir,
    projectDir: scope.projectDir,
  });
  cleanup.push(() => harness.shutdownSession(scope.turn));
  await harness.startSession();
  return harness;
}

describe("pretty_task_wake_sources tool", () => {
  it("lists found, pending, skipped and load-failed sources with their next step", async () => {
    const scope = await setup();
    const key = JSON.stringify(scope.markerKey);
    const readerFile = userFile(scope, "reader.ts");
    await writeFile(
      readerFile,
      `globalThis[${key}] ??= [];
globalThis[${key}].push("reader:import");
export default () => ({
  id: "reader",
  describe: "reads things",
  watch() { globalThis[${key}].push("reader:watch"); },
  stop() {},
});
`,
    );
    const configuredFile = userFile(scope, "configured.ts");
    await writeFile(
      configuredFile,
      'export default () => ({ id: "configured", describe: "configured source", watch() {}, stop() {} });\n',
    );
    await writeFile(userFile(scope, "configured.params.json"), '{"owner":"acme"}\n');
    const badFile = userFile(scope, "bad.ts");
    await writeFile(badFile, "export default (ctx) => {\n");
    const invalidFile = userFile(scope, "invalid.ts");
    await writeFile(
      invalidFile,
      'export default () => ({ id: "invalid", describe: "invalid config", watch() {}, stop() {} });\n',
    );
    await writeFile(userFile(scope, "invalid.params.json"), "{oops\n");
    await writeFile(
      userFile(scope, "dup1.ts"),
      'export default () => ({ id: "dup", describe: "first", watch() {}, stop() {} });\n',
    );
    await writeFile(
      userFile(scope, "dup2.ts"),
      'export default () => ({ id: "dup", describe: "second", watch() {}, stop() {} });\n',
    );
    const projectSource = projectFile(scope, "proj.ts");
    await writeFile(
      projectSource,
      `globalThis[${key}] ??= [];
globalThis[${key}].push("proj:import");
export default () => ({
  id: "proj",
  watch() { globalThis[${key}].push("proj:watch"); },
  stop() {},
});
`,
    );
    await writeWakePresence(scope.agentDir, {
      sessionId: "s1",
      pid: process.pid,
      sourceId: "reader",
    });

    const harness = await start(scope);
    expect(harness.toolNames).toContain("pretty_task_wake_sources");
    scope.events().length = 0;

    const listing = resultText(await harness.call("pretty_task_wake_sources", {}, scope.turn));
    expect(listing).toContain("Wake sources (");
    expect(listing).toContain("id: reader");
    expect(listing).toContain(`file: ${readerFile}`);
    expect(listing).toContain("describe: reads things");
    expect(listing).toContain("state: found");
    expect(listing).toContain("listeners: listening (this session)");
    expect(listing).toContain("last event: never");
    expect(listing).toContain("last error: none");

    expect(listing).toContain("id: configured");
    expect(listing).toContain(`file: ${configuredFile}`);
    expect(listing).toContain('params: {"owner":"acme"}');

    expect(listing).toContain("id: proj.ts");
    expect(listing).toContain(`file: ${projectSource}`);
    expect(listing).toContain("state: pending confirmation");
    expect(listing).toContain("code: trust-required");
    expect(listing).toContain(`Next: /pretty-task-trust-source ${projectSource}`);

    expect(listing).toContain(`file: ${badFile}`);
    expect(listing).toContain("state: load failed:");
    expect(listing).toContain("code: import-failed");
    expect(listing).toContain(
      "Next: fix the import or dependency error, then run /pretty-task-reload-sources.",
    );

    expect(listing).toContain(`file: ${invalidFile}`);
    expect(listing).toContain("code: invalid-config");
    expect(listing).toContain("Next: fix the params file, then run /pretty-task-reload-sources.");

    expect(listing).toContain('state: skipped: id "dup" is already provided by user');
    expect(listing).toContain("code: duplicate-id");
    expect(listing).toContain("Next: fix the source and run /pretty-task-reload-sources.");

    // Read-only: the snapshot was already loaded at session start; the tool call
    // imported nothing, started no watch, wrote no state file and added no presence.
    expect(scope.events()).toEqual([]);
    expect(scope.events()).not.toContain("reader:watch");
    expect(scope.events()).not.toContain("proj:import");
    expect(scope.events()).not.toContain("proj:watch");
    await expect(
      readFile(sourceStatePath({ cwd: scope.projectDir, sessionId: "s1" }, "reader"), "utf8"),
    ).rejects.toThrow();
    expect(await readWakePresence(scope.agentDir)).toHaveLength(1);
  });

  it("lists the built-in GitHub sources when no source file was discovered", async () => {
    const scope = await setup();
    const harness = await start(scope);
    const result = await harness.call("pretty_task_wake_sources", {}, scope.turn);
    expect(resultText(result)).toContain("Wake sources (3):");
    expect(resultText(result)).toContain("id: github");
    expect(resultText(result)).toContain("layer: builtin");
    expect(resultText(result)).toContain("id: github-pr");
    expect(resultText(result)).toContain("id: github-issue");
    expect(result.details).toEqual({ count: 3 });
  });
});
