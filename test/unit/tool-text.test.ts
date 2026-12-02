/**
 * What the tool text costs, pinned so it cannot quietly grow back (issue #57).
 *
 * Two claims are checked here. A rule gets one home: a sentence of the tool
 * description may not also appear in one of that tool's parameter descriptions,
 * because the model reads both in the same request and pays twice. And the whole
 * schema plus the injected usage spec has a ceiling, so the next wording change
 * has to make room instead of adding to it.
 *
 * The measurement itself lives in `scripts/tool-text.mjs` (built tools, the way
 * pi registers them); this test is the guard, not the report.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { describe, expect, it } from "vitest";
import { USAGE_SPEC } from "../../src/prompt/usage-spec.js";
import { TaskSessions } from "../../src/tasks/base/task-sessions.js";
import { ChainTasks } from "../../src/tasks/chain/chain-tasks.js";
import { LoopTasks } from "../../src/tasks/loop/loop-tasks.js";
import { loopTaskTools } from "../../src/tasks/loop/tools.js";
import { ProcessTasks } from "../../src/tasks/process/process-tasks.js";
import { processTaskTools } from "../../src/tasks/process/tools.js";

/**
 * Every tool schema plus the injected spec, in characters. Measured at 15,638 on
 * 2026-12-02, after each default moved out of a description and into its schema
 * (#58); of that, 13,135 is the tool text. The ceiling sits just above the total,
 * so a new sentence has to come out of an old one.
 */
const PROMPT_TEXT_LIMIT = 15_700;

/** A sentence this long is a rule, not a label; shorter ones are names and units. */
const SENTENCE_MIN = 40;

/** The tools as pi registers them, without a turn ever reaching a store. */
function registered() {
  const sessions = new TaskSessions();
  const processes = new ProcessTasks({ sessions });
  return [
    ...processTaskTools(processes, new ChainTasks({ sessions, processes: () => processes })),
    ...loopTaskTools(new LoopTasks({ sessions })),
  ];
}

/** Sentences, so a rule that moved is compared with the rule, not with its commas. */
function sentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+/u)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length >= SENTENCE_MIN);
}

interface SchemaNode {
  description?: unknown;
  properties?: Record<string, SchemaNode>;
}

/** The description text of every parameter of a tool, at any depth. */
function parameterDescriptions(parameters: unknown): Map<string, string> {
  const found = new Map<string, string>();
  const walk = (node: SchemaNode, path: string) => {
    for (const [name, child] of Object.entries(node.properties ?? {})) {
      const here = path === "" ? name : `${path}.${name}`;
      if (typeof child.description === "string") found.set(here, child.description);
      walk(child, here);
    }
  };
  walk(parameters as SchemaNode, "");
  return found;
}

describe("the tool text", () => {
  it("gives every rule one home", () => {
    const shared: string[] = [];
    for (const tool of registered()) {
      const description = new Set(sentences(tool.description));
      for (const [parameter, text] of parameterDescriptions(tool.parameters)) {
        for (const sentence of sentences(text)) {
          if (description.has(sentence)) shared.push(`${tool.name} ${parameter}: ${sentence}`);
        }
      }
    }
    expect(shared).toEqual([]);
  });

  it("stays under the prompt ceiling, schemas and usage spec together", () => {
    const schema = registered().reduce(
      (total, tool) => total + tool.description.length + JSON.stringify(tool.parameters).length,
      0,
    );
    expect(schema + USAGE_SPEC.length).toBeLessThanOrEqual(PROMPT_TEXT_LIMIT);
  });
});
