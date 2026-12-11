/**
 * The four session cards, read through their real renderers: what each card says
 * and which facts survive on its status line. The card's frame and measuring are
 * `card.test.ts`; this file owns the four fillings.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { describe, expect, it } from "vitest";
import { renderLoopWake } from "../../src/ui/loop-wake.js";
import { renderLoopSignal, renderTaskFinished } from "../../src/ui/notification.js";
import { plainTheme } from "../support/extension-harness.js";

const THEME = plainTheme();
const OPTIONS = { expanded: false, outputPad: 0, keyText: () => "", keyHint: () => "" };

function draw(component: { render(width: number): readonly string[] } | undefined): string {
  return component === undefined ? "" : component.render(80).join("\n");
}

const message = (details: unknown, content = "") => ({
  role: "custom",
  customType: "test",
  content,
  display: true,
  details,
});

describe("the finished card", () => {
  it("puts the ending, the record, the exit code and the output tail on one card", () => {
    const card = draw(
      renderTaskFinished(
        message({
          id: "bg-uqn9o",
          name: "sleep 1s 测试",
          kind: "process",
          status: "completed",
          durationMs: 1100,
          exitCode: 0,
          outputTail: "done",
        }) as never,
        OPTIONS,
        THEME,
      ),
    );
    expect(card).toContain("● completed");
    expect(card).toContain("bg-uqn9o");
    expect(card).toContain("process");
    expect(card).toContain("exit 0");
    expect(card).toContain("done");
    expect(card).toContain("read: pretty_task_bg_logs id=bg-uqn9o");
  });

  it("keeps the kill reason beside the ending", () => {
    const card = draw(
      renderTaskFinished(
        message({
          id: "k1x9zq",
          name: "dev server",
          kind: "process",
          status: "killed",
          durationMs: 65_000,
          exitCode: null,
          reason: "the user killed it",
        }) as never,
        OPTIONS,
        THEME,
      ),
    );
    expect(card).toContain("● killed");
    expect(card).toContain("the user killed it");
  });

  it("says how much output it left out", () => {
    const card = draw(
      renderTaskFinished(
        message({
          id: "bg-1",
          name: "build",
          kind: "process",
          status: "failed",
          durationMs: 2000,
          exitCode: 1,
          outputTail: "boom",
          outputTruncated: true,
        }) as never,
        OPTIONS,
        THEME,
      ),
    );
    expect(card).toContain("… older output left out");
  });
});

describe("the signal card", () => {
  it("names the fire, its exit code and the report head", () => {
    const card = draw(
      renderLoopSignal(
        message({
          id: "lc-7k2m9",
          name: "ci-poll",
          command: "ci-status",
          fire: 8,
          exitCode: 1,
          durationMs: 2100,
          endedAt: 0,
          outputHead: "main is 3 commits ahead",
          outputLines: 3,
        }) as never,
        OPTIONS,
        THEME,
      ),
    );
    expect(card).toContain("⚑ signalled");
    expect(card).toContain("fire #8");
    expect(card).toContain("exit 1");
    expect(card).toContain("main is 3 commits ahead");
    expect(card).toContain("… 2 more lines");
    expect(card).toContain("read: pretty_task_loop_list id=lc-7k2m9");
  });
});

describe("the wake card", () => {
  it("shows the loop, its schedule and the prompt the fire carried", () => {
    const card = draw(
      renderLoopWake(
        message(
          { id: "lp-chip4", name: "hourly-review", schedule: "0 * * * *", fire: 6 },
          "Review the commits from the last hour.",
        ) as never,
        OPTIONS,
        THEME,
      ),
    );
    expect(card).toContain("↻ loop fire");
    expect(card).toContain("hourly-review");
    expect(card).toContain("0 * * * *");
    expect(card).toContain("fire #6");
    expect(card).toContain("Review the commits from the last hour.");
  });
});
