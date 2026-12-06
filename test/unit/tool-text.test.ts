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

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { USAGE_SPEC } from "../../src/prompt/usage-spec.js";
import { defaultShortcuts } from "../../src/tasks/base/shortcut.js";
import { TaskSessions } from "../../src/tasks/base/task-sessions.js";
import { ChainTasks } from "../../src/tasks/chain/chain-tasks.js";
import { LoopTasks } from "../../src/tasks/loop/loop-tasks.js";
import { loopTaskTools } from "../../src/tasks/loop/tools.js";
import { ProcessTasks } from "../../src/tasks/process/process-tasks.js";
import { processTaskTools } from "../../src/tasks/process/tools.js";

/**
 * Every tool schema plus the injected spec, in characters. Measured at 15,687 on
 * 2026-12-05; of that, 13,158 is the tool text. The ceiling sits just above the
 * total, so a new sentence has to come out of an old one.
 */
const PROMPT_TEXT_LIMIT = 15_700;

/** A sentence this long is a rule, not a label; shorter ones are names and units. */
const SENTENCE_MIN = 40;

/** The keys a default load binds: what a fixture with no configuration shows (ADR-0037). */
const SHORTCUTS = defaultShortcuts(process.platform);

/** The tools as pi registers them, without a turn ever reaching a store. */
function registered() {
  const sessions = new TaskSessions();
  const processes = new ProcessTasks({ sessions });
  return [
    ...processTaskTools(
      processes,
      new ChainTasks({ sessions, processes: () => processes }),
      undefined,
      {
        shortcuts: SHORTCUTS,
      },
    ),
    ...loopTaskTools(new LoopTasks({ sessions })),
  ];
}

/** The registered text in characters: every tool's description and schema, plus the spec. */
function currentText(): number {
  return registered().reduce(
    (total, tool) => total + tool.description.length + JSON.stringify(tool.parameters).length,
    USAGE_SPEC.length,
  );
}

/**
 * The #60 event-loop tools as drafted, and the usage-spec block that would land
 * with them. Both sit on disk because a draft is not registered: nothing in
 * `src/` carries their text, so the price of a design would otherwise be measured
 * from a number copied out of a transcript (issue #60).
 */
const DRAFT = join(import.meta.dirname, "..", "fixtures", "tool-text-draft-60.json");
const DRAFT_SPEC = join(import.meta.dirname, "..", "fixtures", "tool-text-spec-60.txt");

/** One draft tool's text, measured the way pi carries it. */
interface DraftTool {
  name: string;
  description: string;
  parameters: unknown;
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
    expect(currentText()).toBeLessThanOrEqual(PROMPT_TEXT_LIMIT);
  });

  it("prices a draft the package does not ship yet, and lands at 17,966", async () => {
    const drafts = JSON.parse(await readFile(DRAFT, "utf8")) as DraftTool[];
    const specAddition = await readFile(DRAFT_SPEC, "utf8");

    expect(drafts.map((tool) => tool.name)).toEqual([
      "pretty_task_loop_create_event",
      "pretty_task_loop_listen",
      "pretty_task_loop_unlisten",
    ]);
    const draftText = drafts.reduce(
      (total, tool) => total + tool.description.length + JSON.stringify(tool.parameters).length,
      0,
    );
    expect(draftText).toBe(1_878);

    // 15,687 + 1,878 + 401 = 17,966: the number that sets the next ceiling. The
    // existing side moves when a tool or the spec changes, so this line moves with it.
    expect(currentText() + draftText + specAddition.length).toBe(17_966);
  });
});
