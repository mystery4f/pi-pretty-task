/**
 * The injected usage spec, pinned where it is cheap to check (ADR-0032).
 *
 * Three claims matter. The text is a compile-time constant, because anything that
 * changes between turns makes every request a cache miss while looking like a
 * helpful dynamic hint. The repository keeps the same text in `AGENTS.md` so the
 * whole spec can be read as one thing, so the two copies are compared here — a
 * change to either alone fails. And the injection never rebuilds the section
 * record: pi orders the prompt by section, so a section that moves is a changed
 * prefix and a full re-pay.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  appendUsageSectionToPrompt,
  attachUsageSection,
  USAGE_SPEC,
  USAGE_SPEC_TAG,
} from "../../src/prompt/usage-spec.js";

/** The spec's ceiling: it sits in the prompt on every request. */
const SPEC_LIMIT = 2600;

const AGENTS_MD = readFileSync(new URL("../../AGENTS.md", import.meta.url), "utf8");

/** The review copy in `AGENTS.md`, between its two markers. */
function reviewedSpec(): string {
  const match =
    /<!-- usage-spec:start -->\n```text\n([\s\S]*?)\n```\n<!-- usage-spec:end -->/u.exec(AGENTS_MD);
  if (match?.[1] === undefined) throw new Error("the usage spec block is not in AGENTS.md");
  return match[1];
}

describe("the usage spec", () => {
  it("is the same text as the review copy in AGENTS.md", () => {
    expect(USAGE_SPEC).toBe(reviewedSpec());
  });

  it("carries nothing that changes between turns", () => {
    // A date, a task id or a count here would miss the cache on every turn of a
    // session that keeps working, which is the opposite of the point (ADR-0028).
    expect(USAGE_SPEC).not.toMatch(/\d{4}-\d{2}-\d{2}/u);
    expect(USAGE_SPEC).not.toMatch(/bg-[a-z0-9]{5}/u);
    expect(USAGE_SPEC).not.toMatch(/\b\d+ (?:tasks?|runs?|running)\b/u);
  });

  it("states one wake channel per task exactly once", () => {
    // The one rule that spans both families: repeated per tool it would be two
    // homes for one sentence (ADR-0032).
    const mentions = USAGE_SPEC.split("one wake channel").length - 1;
    expect(mentions).toBe(1);
  });

  it("stays under its ceiling", () => {
    expect(USAGE_SPEC.length).toBeLessThanOrEqual(SPEC_LIMIT);
  });
});

describe("the injection", () => {
  it("adds the section when the session holds one of these tools", () => {
    const options: Parameters<typeof attachUsageSection>[0] = {
      selectedTools: ["bash", "pretty_task_bg_run"],
    };
    attachUsageSection(options);
    expect(options.sections).toEqual({ [USAGE_SPEC_TAG]: USAGE_SPEC });
  });

  it("adds nothing when no tool of this plugin is active", () => {
    // A subagent without these tools would pay for a spec naming calls it cannot make.
    const options: Parameters<typeof attachUsageSection>[0] = { selectedTools: ["bash", "read"] };
    attachUsageSection(options);
    expect(options.sections).toBeUndefined();
  });

  it("leaves the order of the sections it finds alone", () => {
    // Never rebuilt: the key order pi already has is part of the cached prefix.
    const sections: Record<string, string> = { preamble: "one", tools: "two" };
    const options: Parameters<typeof attachUsageSection>[0] = {
      sections,
      selectedTools: ["pretty_task_bg_run"],
    };
    attachUsageSection(options);
    expect(Object.keys(sections)).toEqual(["preamble", "tools", USAGE_SPEC_TAG]);
    expect(options.sections).toBe(sections);
  });

  it("is idempotent, so a second run adds no section and changes none", () => {
    const sections: Record<string, string> = { preamble: "one" };
    attachUsageSection({ sections, selectedTools: ["pretty_task_loop_create"] });
    const first = { ...sections };
    attachUsageSection({ sections, selectedTools: ["pretty_task_loop_create"] });
    expect(sections).toEqual(first);
    expect(Object.keys(sections)).toEqual(["preamble", USAGE_SPEC_TAG]);
  });
});

describe("a frozen system prompt", () => {
  const section = `<${USAGE_SPEC_TAG}>\n${USAGE_SPEC}\n</${USAGE_SPEC_TAG}>`;

  it("appends the section when the live prompt does not carry it", () => {
    const result = appendUsageSectionToPrompt("FROZEN PROMPT", {
      selectedTools: ["bash", "pretty_task_bg_run"],
    });
    expect(result?.systemPrompt).toBe(`FROZEN PROMPT\n\n${section}`);
  });

  it("freezes just the section when the live prompt is empty", () => {
    const result = appendUsageSectionToPrompt("", {
      selectedTools: ["pretty_task_bg_run"],
    });
    expect(result?.systemPrompt).toBe(section);
  });

  it("keeps the sections path once the live prompt carries the section", () => {
    const options: Parameters<typeof attachUsageSection>[0] = {
      sections: {},
      selectedTools: ["pretty_task_bg_run"],
    };
    attachUsageSection(options);
    const live = `BUILT PROMPT\n\n${section}`;
    expect(appendUsageSectionToPrompt(live, options)).toBeUndefined();
  });

  it("does not append a second time to the same frozen text", () => {
    const live = `FROZEN PROMPT\n\n${section}`;
    expect(
      appendUsageSectionToPrompt(live, { selectedTools: ["pretty_task_bg_run"] }),
    ).toBeUndefined();
  });

  it("still appends when the prompt only mentions the tag in prose", () => {
    // A project AGENTS.md that documents this plugin says "the `<pretty-task>`
    // section" — a bare-tag check would read that mention as the section and
    // never append, which is the bug ADR-0049's second revision fixes.
    const live =
      "PROJECT NOTES\n\nIt is injected as the `<pretty-task>` section by " +
      "the `before_agent_start` handler.\n\nMORE NOTES";
    const result = appendUsageSectionToPrompt(live, {
      selectedTools: ["pretty_task_bg_run"],
    });
    expect(result?.systemPrompt).toBe(`${live}\n\n${section}`);
  });
  it("adds nothing without one of these tools, frozen prompt or not", () => {
    expect(
      appendUsageSectionToPrompt("FROZEN PROMPT", { selectedTools: ["bash", "read"] }),
    ).toBeUndefined();
  });
});
