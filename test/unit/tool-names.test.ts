/**
 * The registered tool names are the whole model-facing surface of this package
 * (#38). A bare `bg_run` or `loop_create` reads like it belongs to whoever loaded
 * first, and two extensions that both claim `bg_*` cannot coexist: the model calls
 * one name and cannot tell which extension answered.
 *
 * So the set is asserted literally — exactly sixteen prefixed names, no aliases, one
 * name per tool — and the descriptions are checked for a bare spelling that would
 * send the model to a name that is not registered.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { afterEach, describe, expect, it } from "vitest";

import { DEFAULT_SEARCH_MATCHES } from "../../src/tasks/base/search.js";
import { DEFAULT_FOLLOW_SECONDS, DEFAULT_WAIT_SECONDS } from "../../src/tasks/process/limits.js";
import { DEFAULT_LOG_LINES } from "../../src/tasks/process/tools.js";
import { createHarness } from "../support/extension-harness.js";
import { makeTempDir } from "../support/processes.js";

const cleanup: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanup.length > 0) await cleanup.pop()?.();
});

/** Every name this package registers, spelled once, in registration order. */
const EXPECTED_TOOL_NAMES = [
  "pretty_task_bg_run",
  "pretty_task_bg_status",
  "pretty_task_bg_logs",
  "pretty_task_bg_wait",
  "pretty_task_bg_grep",
  "pretty_task_bg_kill",
  "pretty_task_loop_create",
  "pretty_task_loop_list",
  "pretty_task_loop_update",
  "pretty_task_loop_fire",
  "pretty_task_loop_delete",
  "pretty_task_loop_create_event",
  "pretty_task_loop_listen",
  "pretty_task_loop_unlisten",
  "pretty_task_wake_detail",
  "pretty_task_wake_sources",
] as const;

/** The names this package registered before the prefix; none may survive. */
const OLD_TOOL_NAMES = [
  "bg_run",
  "bg_status",
  "bg_logs",
  "bg_wait",
  "bg_grep",
  "bg_kill",
  "loop_create",
  "loop_list",
  "loop_update",
  "loop_delete",
] as const;

async function loadHarness() {
  const directory = await makeTempDir();
  cleanup.push(directory.dispose);
  return createHarness({ cwd: directory.path, sessionId: "session-tool-names" });
}

describe("the registered tool names", () => {
  it("registers exactly the sixteen pretty_task_ names and nothing else", async () => {
    const harness = await loadHarness();

    expect([...harness.toolNames].sort()).toEqual([...EXPECTED_TOOL_NAMES].sort());
    expect(harness.toolNames).toHaveLength(EXPECTED_TOOL_NAMES.length);

    for (const name of OLD_TOOL_NAMES) {
      expect(harness.toolNames).not.toContain(name);
    }
  });

  it("names no tool by a bare spelling in any description", async () => {
    const harness = await loadHarness();

    for (const name of harness.toolNames) {
      const description = harness.toolDescription(name);
      for (const old of OLD_TOOL_NAMES) {
        // `pretty_task_bg_run` contains `bg_run`, so match the name only where
        // it is not already prefixed: a letter, digit or `_` before it makes it
        // part of the longer, registered spelling.
        expect(description).not.toMatch(new RegExp(`(?<![\\w])${old}(?![\\w])`, "u"));
      }
    }
  });
});

/**
 * The default each parameter means when the model leaves it out (#58). The schema
 * carries it so the model can omit the argument; the code still picks it when the
 * argument is absent. Both halves are asserted, so neither drifts from the other:
 * a changed constant fails here, and a description that restates the value fails
 * the second case.
 */
const DECLARED_DEFAULTS: ReadonlyArray<readonly [string, string, unknown]> = [
  ["pretty_task_bg_run", "shell", "default"],
  ["pretty_task_bg_run", "wait", false],
  ["pretty_task_bg_run", "onReload", "handover"],
  ["pretty_task_bg_logs", "lines", DEFAULT_LOG_LINES],
  ["pretty_task_bg_logs", "timeoutSeconds", DEFAULT_FOLLOW_SECONDS],
  ["pretty_task_bg_wait", "mode", "all"],
  ["pretty_task_bg_wait", "timeoutSeconds", DEFAULT_WAIT_SECONDS],
  ["pretty_task_bg_grep", "ignoreCase", true],
  ["pretty_task_bg_grep", "maxMatches", DEFAULT_SEARCH_MATCHES],
  ["pretty_task_loop_create", "wakeOnFailure", true],
];

type PropertySchema = Record<string, unknown>;

/** One registered tool's `properties`, or an empty map when it declares none. */
function propertiesOf(harness: Awaited<ReturnType<typeof loadHarness>>, tool: string) {
  const schema = harness.toolParameters(tool);
  const properties = schema.properties;
  return (properties ?? {}) as Record<string, PropertySchema>;
}

describe("the declared schema defaults", () => {
  it("declares each default whose value the code picks when the argument is absent", async () => {
    const harness = await loadHarness();

    for (const [tool, parameter, expected] of DECLARED_DEFAULTS) {
      const property = propertiesOf(harness, tool)[parameter];
      expect(property, `${tool}.${parameter} is not a registered parameter`).toBeDefined();
      expect(property?.default, `${tool}.${parameter} default`).toEqual(expected);
    }
  });

  it("never restates a declared default in the parameter's description", async () => {
    const harness = await loadHarness();

    for (const tool of harness.toolNames) {
      for (const [parameter, property] of Object.entries(propertiesOf(harness, tool))) {
        if (property.default === undefined) continue;
        const description = property.description;
        if (typeof description !== "string") continue;
        expect(description, `${tool}.${parameter} restates its default`).not.toContain(
          "Defaults to",
        );
      }
    }
  });
});
