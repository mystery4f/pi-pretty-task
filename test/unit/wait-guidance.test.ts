/**
 * The tool text as text, pinned where it is cheap to check (ADR-0028, ADR-0032).
 *
 * Two claims are worth a test rather than a habit. The description says what the
 * tool does and nothing else, so the template names — a value of one parameter —
 * live in that parameter's description and the description itself cannot grow
 * with the config. And the nudge is one sentence about a pattern, never about a
 * particular task, so it cannot leak an id into the next turn's prompt.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { describe, expect, it } from "vitest";
import { defaultShortcuts } from "../../src/tasks/base/shortcut.js";
import { TaskSessions } from "../../src/tasks/base/task-sessions.js";
import { ChainTasks } from "../../src/tasks/chain/chain-tasks.js";
import { ProcessTasks } from "../../src/tasks/process/process-tasks.js";
import type { CommandTemplate } from "../../src/tasks/process/templates.js";
import { processTaskTools, WAIT_AFTER_RUN_NUDGE } from "../../src/tasks/process/tools.js";

/** The `template` description's ceiling, list of templates included. */
const TEMPLATE_DESCRIPTION_LIMIT = 900;

/** The keys a default load binds: what a fixture with no configuration shows (ADR-0037). */
const SHORTCUTS = defaultShortcuts(process.platform);

/** The tools as pi registers them, without a turn ever reaching a store. */
function registered(templates: ReadonlyMap<string, CommandTemplate> = new Map()) {
  const sessions = new TaskSessions();
  const processes = new ProcessTasks({ sessions });
  return processTaskTools(
    processes,
    new ChainTasks({ sessions, processes: () => processes }),
    templates,
    { shortcuts: SHORTCUTS },
  );
}

function runTool(templates?: ReadonlyMap<string, CommandTemplate>) {
  const run = registered(templates).find((tool) => tool.name === "pretty_task_bg_run");
  if (run === undefined) throw new Error("pretty_task_bg_run is not registered");
  return run;
}

function templateDescription(templates?: ReadonlyMap<string, CommandTemplate>): string {
  const parameters = runTool(templates).parameters as {
    properties?: { template?: { description?: string } };
  };
  return parameters.properties?.template?.description ?? "";
}

/** More templates than the budget holds, so the list is the worst case, not a short one. */
function manyTemplates(): ReadonlyMap<string, CommandTemplate> {
  const templates = new Map<string, CommandTemplate>();
  for (let index = 0; index < 40; index += 1) {
    templates.set(`template-${String(index)}-with-a-long-name`, {
      command: "npm run something-that-takes-a-while",
    });
  }
  return templates;
}

describe("the run description", () => {
  it("says what the tool does, and stops there", () => {
    // The one line the model picks this tool with. `after` and `wait` are the
    // parameters' own business, and how several runs relate is the usage spec's
    // (ADR-0032): a second copy here is a second place to drift.
    expect(runTool().description).toBe(
      "Run a command in the background. Without `wait` it returns a task id at once; with it, the ending.",
    );
  });

  it("carries no template names and no reload note", () => {
    const text = runTool(manyTemplates()).description;
    expect(text).not.toContain("Command templates available here");
    expect(text).not.toContain("captured at load");
  });

  it("keeps the rule out of the parameter descriptions too", () => {
    const parameters = runTool().parameters as {
      properties?: { wait?: { description?: string } };
    };
    const text: string = parameters.properties?.wait?.description ?? "";
    expect(text).toContain("Keep this call open until the command ends");
    expect(text).not.toContain("600 seconds");
    expect(text).not.toContain("next step needs");
  });
});

describe("the template description", () => {
  it("names what this load can accept", () => {
    const templates = new Map<string, CommandTemplate>([["build", { command: "npm run build" }]]);
    const text = templateDescription(templates);
    expect(text).toContain("build (npm run build)");
    // Without the names the only way to learn them is to fail a call.
    expect(text).toContain("An unknown name is rejected with the names that do exist");
  });

  it("says so when nothing is configured", () => {
    expect(templateDescription()).toContain("No command templates are configured");
    expect(templateDescription()).not.toContain("Command templates available here");
  });

  it("states when the names were read", () => {
    // A stale name reported as a bug costs a round; the note is what prevents it.
    expect(templateDescription()).toContain("captured at load");
    expect(templateDescription()).toContain("without /reload");
  });

  it("stays under its ceiling with no templates at all", () => {
    expect(templateDescription().length).toBeLessThanOrEqual(TEMPLATE_DESCRIPTION_LIMIT);
  });

  it("stays under its ceiling when the list is at its budget", () => {
    expect(templateDescription(manyTemplates()).length).toBeLessThanOrEqual(
      TEMPLATE_DESCRIPTION_LIMIT,
    );
  });
});

describe("the nudge", () => {
  it("is one sentence about a pattern, never about a task", () => {
    expect(WAIT_AFTER_RUN_NUDGE).not.toContain("\n");
    expect(WAIT_AFTER_RUN_NUDGE).not.toMatch(/bg-[a-z0-9]{5}/u);
    expect(WAIT_AFTER_RUN_NUDGE).toContain("waitSeconds");
  });
});
