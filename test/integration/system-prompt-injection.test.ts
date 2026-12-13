/**
 * The usage spec must reach the model even when another extension froze the
 * system prompt first (ADR-0049). The handler registered by the real composition
 * root is driven here through the same event pi emits; the frozen text is what a
 * preceding `before_agent_start` handler leaves in `forceSystemPrompt`.
 *
 * No child process is spawned: the subject is the prompt seam, and a spawn would
 * only measure the supervisor this change does not touch.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { afterEach, describe, expect, it } from "vitest";
import { USAGE_SPEC, USAGE_SPEC_TAG } from "../../src/prompt/usage-spec.js";
import { createHarness, type Turn } from "../support/extension-harness.js";
import { makeTempDir } from "../support/processes.js";

const cleanup: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanup.length > 0) await cleanup.pop()?.();
});

const SECTION = `<${USAGE_SPEC_TAG}>\n${USAGE_SPEC}\n</${USAGE_SPEC_TAG}>`;

async function setup(): Promise<{ harness: ReturnType<typeof createHarness>; turn: Turn }> {
  const dir = await makeTempDir();
  cleanup.push(dir.dispose);
  const turn: Turn = { cwd: dir.path, sessionId: "session-frozen-prompt" };
  return { harness: createHarness(turn), turn };
}

/** The event shape pi hands a handler: `systemPrompt` is a getter over the options. */
function beforeAgentStart(options: {
  readonly forceSystemPrompt?: string;
  readonly selectedTools: readonly string[];
}): { readonly type: string } & Record<string, unknown> {
  const systemPromptOptions: {
    forceSystemPrompt?: string;
    selectedTools: string[];
    sections: Record<string, string>;
  } = { selectedTools: [...options.selectedTools], sections: {} };
  if (options.forceSystemPrompt !== undefined) {
    systemPromptOptions.forceSystemPrompt = options.forceSystemPrompt;
  }
  return {
    type: "before_agent_start",
    messageType: "user",
    prompt: "hello",
    get systemPrompt() {
      const forced = systemPromptOptions.forceSystemPrompt;
      if (forced !== undefined) return forced;
      const content = systemPromptOptions.sections[USAGE_SPEC_TAG];
      if (content === undefined) return "BUILT PROMPT";
      return `BUILT PROMPT\n\n<${USAGE_SPEC_TAG}>\n${content}\n</${USAGE_SPEC_TAG}>`;
    },
    systemPromptOptions,
  };
}
describe("the usage spec in a frozen system prompt", () => {
  it("appends the section when an earlier handler froze the prompt", async () => {
    const { harness, turn } = await setup();
    const event = beforeAgentStart({
      forceSystemPrompt: "FROZEN PROMPT",
      selectedTools: ["bash", "pretty_task_bg_run"],
    });

    const results = await harness.emitWithResults(event, turn);
    const result = results.at(-1) as { systemPrompt?: string } | undefined;

    expect(result?.systemPrompt).toBe(`FROZEN PROMPT\n\n${SECTION}`);
    expect(event.systemPromptOptions).toMatchObject({
      sections: { [USAGE_SPEC_TAG]: USAGE_SPEC },
    });
  });

  it("keeps the sections path when no earlier handler froze the prompt", async () => {
    const { harness, turn } = await setup();
    const event = beforeAgentStart({ selectedTools: ["bash", "pretty_task_bg_run"] });

    const results = await harness.emitWithResults(event, turn);

    expect(results).toEqual([undefined]);
    expect(event.systemPromptOptions).toMatchObject({
      sections: { [USAGE_SPEC_TAG]: USAGE_SPEC },
    });
  });

  it("adds nothing to a frozen prompt when the session holds no tool", async () => {
    const { harness, turn } = await setup();
    const event = beforeAgentStart({
      forceSystemPrompt: "FROZEN PROMPT",
      selectedTools: ["bash", "read"],
    });

    const results = await harness.emitWithResults(event, turn);

    expect(results).toEqual([undefined]);
    expect(event.systemPromptOptions).toMatchObject({ sections: {} });
  });
  it("does not append a second time when the frozen prompt already carries it", async () => {
    const { harness, turn } = await setup();
    const event = beforeAgentStart({
      forceSystemPrompt: `FROZEN PROMPT\n\n${SECTION}`,
      selectedTools: ["pretty_task_bg_run"],
    });

    const results = await harness.emitWithResults(event, turn);

    expect(results).toEqual([undefined]);
  });
  it("appends when the frozen prompt only mentions the tag in prose", async () => {
    const { harness, turn } = await setup();
    const event = beforeAgentStart({
      forceSystemPrompt:
        "PROJECT NOTES\n\nIt is injected as the `<pretty-task>` section by the handler.",
      selectedTools: ["pretty_task_bg_run"],
    });

    const results = await harness.emitWithResults(event, turn);
    const result = results.at(-1) as { systemPrompt?: string } | undefined;

    expect(result?.systemPrompt).toBe(
      `PROJECT NOTES\n\nIt is injected as the \`<pretty-task>\` section by the handler.\n\n${SECTION}`,
    );
  });
});
