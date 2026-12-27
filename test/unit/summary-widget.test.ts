/**
 * The summary widget above the editor: one rounded frame around the folded line,
 * and a left click that swaps it for a compact list of recent records (ADR-0051).
 * Tests read the frame structurally and the details as plain text.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { describe, expect, it } from "vitest";
import type { Task } from "../../src/tasks/base/task.js";
import { type PanelTaskView, rowOf } from "../../src/ui/panel/model.js";
import { SUMMARY_DETAIL_ROWS, SUMMARY_TITLE, SummaryWidget } from "../../src/ui/summary-widget.js";
import { plainTheme } from "../support/extension-harness.js";

const THEME = plainTheme();
const NOW = 1_000_000;

function processTask(
  id: string,
  name: string,
  overrides: Partial<Extract<Task, { kind: "process" }>> = {},
): PanelTaskView {
  const task: Task = {
    id,
    kind: "process",
    name,
    status: "running",
    createdAt: NOW - 1_000,
    updatedAt: NOW - 1_000,
    command: "echo hi",
    cwd: "/tmp",
    outputPath: `/tmp/${id}.output`,
    outputBytes: 0,
    ...overrides,
  };
  return rowOf(task, NOW);
}

function cmdLoop(id: string, name: string, overrides: Record<string, unknown> = {}): PanelTaskView {
  const task: Task = {
    id,
    kind: "cmd-loop",
    name,
    status: "running",
    createdAt: NOW - 1_000,
    updatedAt: NOW - 1_000,
    command: "check.sh",
    schedule: "10s",
    fires: 3,
    ...overrides,
  } as Task;
  return rowOf(task, NOW);
}

interface DrawOptions {
  readonly folded?: string;
  readonly views?: readonly PanelTaskView[];
  readonly expanded?: boolean;
  readonly onToggle?: () => void;
}

function widget(options: DrawOptions = {}): SummaryWidget {
  const state = { expanded: options.expanded ?? false };
  return new SummaryWidget({
    folded: options.folded ?? "2 running · /pretty-task-tasks or Alt+Shift+B",
    views: options.views ?? [],
    now: () => NOW,
    isExpanded: () => state.expanded,
    onToggle: () => {
      if (options.onToggle === undefined) state.expanded = !state.expanded;
      else options.onToggle();
    },
    theme: THEME,
  });
}

function text(width: number, options: DrawOptions = {}): string[] {
  return widget(options)
    .render(width)
    .map((line) => stripTerminalSequences(line));
}

describe("the summary widget frame", () => {
  it("draws a rounded frame around the folded line with the package title", () => {
    const lines = text(60);
    expect(lines).toHaveLength(3);
    expect(lines[0]?.trimEnd()).toContain(`╭─ ${SUMMARY_TITLE} `);
    expect(lines[0]?.trimEnd().endsWith("╮")).toBe(true);
    expect(lines[1]?.trim()).toMatch(/^│ 2 running · \/pretty-task-tasks or Alt\+Shift\+B +│$/);
    expect(lines[2]?.trim()).toMatch(/^╰─+╯$/);
  });

  it("keeps every row exactly the terminal width so the right border lines up", () => {
    for (const width of [20, 60, 120]) {
      for (const line of widget().render(width)) expect(visibleWidth(line)).toBe(width);
    }
  });

  it("drops the frame on a terminal too narrow for a box, without wrapping", () => {
    const lines = widget().render(5);
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toContain("╭");
    expect(visibleWidth(lines[0] ?? "")).toBe(5);
  });
});

describe("the summary widget click", () => {
  const event = (type: "click" | "press", button: "left" | "right") => ({
    type,
    button,
    x: 0,
    y: 0,
    screenX: 0,
    screenY: 0,
    width: 80,
    height: 3,
    shift: false,
    alt: false,
    ctrl: false,
  });

  it("toggles on a left click and consumes it", () => {
    let toggled = 0;
    const summary = widget({ onToggle: () => (toggled += 1) });
    expect(summary.handleMouse(event("click", "left"))).toEqual({ handled: true });
    expect(toggled).toBe(1);
  });

  it("ignores other buttons and non-click events", () => {
    let toggled = 0;
    const summary = widget({ onToggle: () => (toggled += 1) });
    expect(summary.handleMouse(event("click", "right"))).toBeUndefined();
    expect(summary.handleMouse(event("press", "left"))).toBeUndefined();
    expect(toggled).toBe(0);
  });
});

describe("the summary widget details", () => {
  it("lists records when expanded and shows nothing beyond the folded line when collapsed", () => {
    const views = [processTask("bg-a", "build", { updatedAt: NOW - 100 })];
    const collapsed = text(80, { views });
    expect(collapsed).toHaveLength(3);
    const expanded = text(80, { views, expanded: true });
    expect(expanded).toHaveLength(4);
    expect(expanded.join("\n")).toContain("build");
    expect(expanded.join("\n")).toContain("bg-a");
  });

  it("orders the rows most recently changed first and caps the list", () => {
    const views = Array.from({ length: SUMMARY_DETAIL_ROWS + 2 }, (_, index) =>
      processTask(`bg-${String(index)}`, `job-${String(index)}`, {
        updatedAt: NOW + index,
      }),
    );
    const lines = text(80, { views, expanded: true }).join("\n");
    expect(lines).toContain(`job-${String(SUMMARY_DETAIL_ROWS + 1)}`);
    expect(lines).not.toContain(`job-0 `);
    expect(lines).toContain("… 2 more · /pretty-task-tasks shows all");
  });

  it("carries the status word, kind, exit code and badges of a record", () => {
    const views = [
      processTask("bg-bad", "broken", { status: "failed", exitCode: 1, updatedAt: NOW - 50 }),
      cmdLoop("lc-sig", "ci-poll", { signalRaised: true, updatedAt: NOW - 10 }),
    ];
    const lines = text(90, { views, expanded: true }).join("\n");
    expect(lines).toContain("failed");
    expect(lines).toContain("exit 1");
    expect(lines).toContain("cmd");
    expect(lines).toContain("⚑ signal");
    expect(lines).toContain("fires");
  });
});
