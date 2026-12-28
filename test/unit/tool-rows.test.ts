/**
 * The call row every pretty_task tool draws. The grammar is one shape, so the
 * tests read it structurally: brand, verb, name, explicit flags, then the body
 * the call carries — never the tool's result, which the result renderer owns.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { Theme } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import {
  describeCall,
  describeResult,
  type PrettyToolName,
  RESULT_PREVIEW_LINES,
} from "../../src/ui/tool-rows.js";
import { plainTheme } from "../support/extension-harness.js";

const THEME = plainTheme();

/** One representative call per tool: the shape a user actually sees. */
const CALLS: ReadonlyArray<[PrettyToolName, Record<string, unknown>, string]> = [
  ["pretty_task_bg_run", { name: "sleep 1s 测试", command: "sleep 1 && echo done" }, "bg run"],
  ["pretty_task_bg_status", {}, "bg status"],
  ["pretty_task_bg_logs", { id: "bg-uqn9o" }, "bg logs"],
  ["pretty_task_bg_wait", { ids: ["bg-uqn9o"] }, "bg wait"],
  ["pretty_task_bg_grep", { id: "bg-uqn9o", pattern: "ERROR" }, "bg grep"],
  ["pretty_task_bg_kill", { id: "bg-uqn9o" }, "bg kill"],
  [
    "pretty_task_loop_create",
    { schedule: "0 * * * *", prompt: "Review the commits." },
    "loop create",
  ],
  ["pretty_task_loop_list", {}, "loop list"],
  ["pretty_task_loop_update", { id: "lp-9f3kd", action: "pause" }, "loop update"],
  ["pretty_task_loop_fire", { id: "lp-9f3kd" }, "loop fire"],
  ["pretty_task_loop_delete", { id: "lp-9f3kd" }, "loop delete"],
  ["pretty_task_wake_detail", { source: "mail", key: "msg-1" }, "wake detail"],
  ["pretty_task_wake_sources", {}, "wake sources"],
];

describe("the pretty_task call row", () => {
  it.each(CALLS)("draws %s as a branded verb", (tool, args, verb) => {
    const lines = describeCall(tool, args, THEME).split("\n");
    expect(lines[0]?.startsWith(`▣ ${verb}`)).toBe(true);
  });

  it("puts the name, the explicit flags and the command on one row", () => {
    const row = describeCall(
      "pretty_task_bg_run",
      {
        name: "sleep 1s 测试",
        command: "sleep 1 && echo done",
        wait: true,
        waitSeconds: 600,
        after: "bg-7h3q2",
      },
      THEME,
    ).split("\n");
    expect(row[0]).toBe("▣ bg run  sleep 1s 测试 · wait 600s · after bg-7h3q2");
    expect(row[1]).toBe("  $ sleep 1 && echo done");
  });

  it("shows a template call as the template it runs", () => {
    const row = describeCall("pretty_task_bg_run", { template: "build" }, THEME).split("\n");
    expect(row[0]).toBe("▣ bg run");
    expect(row[1]).toBe("  ⟳ build");
  });

  it("names the prompt on a loop create", () => {
    const row = describeCall(
      "pretty_task_loop_create",
      { name: "hourly-review", schedule: "0 * * * *", prompt: "Review the commits." },
      THEME,
    ).split("\n");
    expect(row[0]).toBe("▣ loop create  hourly-review · 0 * * * *");
    expect(row[1]).toBe("  ✎ Review the commits.");
  });

  it("does not call a default loop quiet on failure", () => {
    // Absent wakeOnFailure means the default is on; only an explicit false may say otherwise.
    expect(describeCall("pretty_task_loop_create", { schedule: "0 * * * *" }, THEME)).not.toContain(
      "quiet on failure",
    );
    expect(
      describeCall(
        "pretty_task_loop_create",
        { schedule: "0 * * * *", wakeOnFailure: false },
        THEME,
      ),
    ).toContain("quiet on failure");
  });

  it("survives partial arguments and non-objects without a body line", () => {
    expect(describeCall("pretty_task_bg_run", {}, THEME)).toBe("▣ bg run");
    expect(describeCall("pretty_task_bg_run", undefined, THEME)).toBe("▣ bg run");
    expect(describeCall("pretty_task_bg_run", null, THEME)).toBe("▣ bg run");
  });

  it("draws no escape sequence of its own under a plain theme", () => {
    for (const [tool, args] of CALLS) {
      expect(describeCall(tool, args, THEME)).not.toContain(String.fromCharCode(27));
    }
  });
});

describe("the pretty_task result row", () => {
  it("hangs the ending off the call and keeps the output tail", () => {
    const row = describeResult(
      "pretty_task_bg_run",
      {
        content: [{ type: "text", text: "Started background task bg-uqn9o." }],
        details: {
          id: "bg-uqn9o",
          status: "completed",
          elapsedMs: 1100,
          exitCode: 0,
          outputBytes: 5,
          outputTail: "done",
        },
      },
      THEME,
    ).split("\n");
    expect(row[0]).toBe("  └ ● completed  bg-uqn9o  1.1s  exit 0  5 B");
    expect(row[1]).toBe("      done");
  });

  it("names a created loop's schedule", () => {
    const row = describeResult(
      "pretty_task_loop_create",
      {
        content: [{ type: "text", text: "Created loop lp-9f3kd." }],
        details: { id: "lp-9f3kd", status: "running", schedule: "0 * * * *" },
      },
      THEME,
    ).split("\n");
    expect(row[0]).toBe("  └ ● created  lp-9f3kd  0 * * * *");
  });

  it("falls back to the answer's first line when the result carries no facts", () => {
    expect(
      describeResult(
        "pretty_task_bg_logs",
        {
          content: [{ type: "text", text: "Pass the id of the task to read.\nNothing was read." }],
          details: {},
        },
        THEME,
      ),
    ).toBe("  └ ! Pass the id of the task to read.");
  });

  it("clips a long body and says how many lines are hidden", () => {
    const body = Array.from({ length: 12 }, (_, index) => `line ${String(index + 1)}`).join("\n");
    const row = describeResult(
      "pretty_task_bg_logs",
      {
        content: [{ type: "text", text: body }],
        details: { id: "bg-1", status: "running", lines: 12 },
      },
      THEME,
    ).split("\n");
    expect(row).toHaveLength(1 + RESULT_PREVIEW_LINES + 1);
    expect(row.at(-1)).toBe("      … 4 more lines");
  });

  it("draws command and result text in `text` on the tool background, not `muted`", () => {
    const painted: Array<{ colour: string; text: string }> = [];
    const record = (colour: string, text: string): string => {
      painted.push({ colour, text });
      return text;
    };
    const theme = { fg: record, bold: (text: string) => text } as unknown as Theme;
    describeCall("pretty_task_bg_run", { command: "npm run build", name: "build" }, theme);
    describeResult(
      "pretty_task_bg_run",
      {
        content: [{ type: "text", text: "Started bg-1." }],
        details: { id: "bg-1", status: "running" },
      },
      theme,
    );

    expect(painted.find((stroke) => stroke.text === "$ npm run build")?.colour).toBe("text");
    expect(painted.some((stroke) => stroke.colour === "muted")).toBe(false);
  });
});
