/**
 * Panel seam: the `/pretty-task-tasks` overlay is one screen of keyboard interaction, so it
 * is driven here the way a terminal drives it — raw key bytes in, rendered lines
 * out. The panel reads through a narrow source, so these tests need no process.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import type { Theme } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WakeHistoryEntry } from "../../src/sources/history.js";
import { formatClockTime, formatDuration } from "../../src/tasks/base/format.js";
import type { OutputTail } from "../../src/tasks/base/output.js";
import { defaultShortcuts } from "../../src/tasks/base/shortcut.js";
import type {
  ChainTask,
  CmdLoopTask,
  EventLoopTask,
  FireRecord,
  ProcessTask,
  PromptLoopTask,
} from "../../src/tasks/base/task.js";
import type { Iteration, IterationCall } from "../../src/tasks/loop/iteration.js";
import type { PromptPreview } from "../../src/tasks/loop/prompt-file.js";
import { block, detailRows } from "../../src/ui/panel/detail.js";
import { LIST_KEYS, PROCESS_KEYS } from "../../src/ui/panel/keys.js";
import { LABEL_WIDTH } from "../../src/ui/panel/model.js";
import {
  DEFAULT_PANEL_FILTER,
  DEFAULT_RENDER_ROWS,
  DETAIL_OUTPUT_LINES,
  IDLE_REFRESH_MS,
  LIST_VISIBLE_ROWS,
  PANEL_FILTERS,
  PANEL_TABS,
  type PanelFilter,
  type PanelSource,
  type PanelStopResult,
  type PanelTab,
  type PanelTaskView,
  type PanelWakeSource,
  REFRESH_MS,
  rememberPanelTab,
  TasksPanel,
} from "../../src/ui/panel/tasks-panel.js";
import type { PanelView } from "../../src/ui/panel/view.js";
import { wakeSourceAreaRows } from "../../src/ui/panel/wake-sources.js";
import { STATUS_COLOUR } from "../../src/ui/status-colour.js";
import { plainTheme } from "../support/extension-harness.js";

const UP = "\u001b[A";
const DOWN = "\u001b[B";
const LEFT = "\u001b[D";
const ENTER = "\r";
const WIDTH = 100;

/** One row as the store would hand it to the panel. */
function view(
  id: string,
  overrides: Partial<ProcessTask> = {},
  elapsedMs = 5000,
  outputBytes = 1024,
): PanelTaskView {
  const created = overrides.createdAt ?? 1_000;
  const task: ProcessTask = {
    id,
    kind: "process",
    name: `task ${id}`,
    status: "running",
    createdAt: created,
    updatedAt: created,
    command: "npm run dev",
    cwd: "/work",
    outputPath: `/work/.pi/tasks/session/${id}.output`,
    outputBytes,
    ...overrides,
  };
  return { task, elapsedMs, outputBytes };
}

/** One loop row, with the iterations the store keeps under it. */
function loopView(
  id: string,
  overrides: Partial<PromptLoopTask> = {},
  elapsedMs = 12_000,
  untilNextFireMs?: number,
): PanelTaskView {
  const created = overrides.createdAt ?? 1_000;
  const task: PromptLoopTask = {
    id,
    kind: "prompt-loop",
    name: `loop ${id}`,
    status: "running",
    createdAt: created,
    updatedAt: created,
    schedule: "10s",
    prompt: "review the diff",
    fires: 0,
    iterations: [],
    ...overrides,
  };
  return {
    task,
    elapsedMs,
    outputBytes: 0,
    ...(untilNextFireMs === undefined ? {} : { untilNextFireMs }),
  };
}

/** True when a rendered row carries this strip cell. */
function row_shows(row: string, cell: string): boolean {
  return row.includes(cell);
}

/** A command loop row: a schedule whose fires are process tasks of their own. */
function cmdLoopView(
  id: string,
  overrides: Partial<CmdLoopTask> = {},
  elapsedMs = 12_000,
  untilNextFireMs?: number,
): PanelTaskView {
  const created = overrides.createdAt ?? 1_000;
  const task: CmdLoopTask = {
    id,
    kind: "cmd-loop",
    name: `loop ${id}`,
    status: "running",
    createdAt: created,
    updatedAt: created,
    schedule: "10s",
    command: "node watch.js",
    fires: 0,
    fireHistory: [],
    ...overrides,
  };
  return {
    task,
    elapsedMs,
    outputBytes: 0,
    ...(untilNextFireMs === undefined ? {} : { untilNextFireMs }),
  };
}

/**
 * One chain: a queue of step ids and a cursor (ADR-0013). The steps themselves are
 * ordinary process records, listed separately so a test can resolve them by id.
 */
function eventLoopView(
  id: string,
  overrides: Partial<EventLoopTask> = {},
  elapsedMs = 12_000,
): PanelTaskView {
  const created = overrides.createdAt ?? 1_000;
  const task: EventLoopTask = {
    id,
    kind: "event-loop",
    name: `loop ${id}`,
    status: "running",
    createdAt: created,
    updatedAt: created,
    prompt: "react to the wake event",
    trigger: { source: "presence" },
    listening: true,
    fires: 0,
    iterations: [],
    ...overrides,
  };
  return { task, elapsedMs, outputBytes: 0 };
}

function chainView(
  id: string,
  overrides: Partial<ChainTask> = {},
  elapsedMs = 8_000,
): PanelTaskView {
  const created = overrides.createdAt ?? 1_000;
  const task: ChainTask = {
    kind: "chain",
    id,
    name: `chain ${id}`,
    status: "running",
    createdAt: created,
    updatedAt: created,
    steps: [],
    cursor: 0,
    ...overrides,
  };
  return { task, elapsedMs, outputBytes: 0 };
}
/** One fire, as the loop keeps it: the numbers a fire row prints. */
function fireOf(fire: number, overrides: Partial<FireRecord> = {}): FireRecord {
  const at = CLOCK + fire * 10_000;
  return {
    fire,
    at,
    startedAt: at,
    endedAt: at + 800,
    outcome: "success",
    exitCode: 0,
    durationMs: 800,
    outputBytes: 120,
    taskId: `bg-${String(fire).padStart(5, "0")}`,
    ...overrides,
  };
}

const CLOCK = Date.UTC(2026, 0, 1, 9, 0, 0);

function callOf(
  id: string,
  tool: string,
  subject: string,
  overrides: Partial<IterationCall> = {},
): IterationCall {
  return { id, tool, subject, startedAt: CLOCK, status: "completed", ...overrides };
}

function iterationOf(
  fire: number,
  calls: IterationCall[] = [],
  overrides: Partial<Iteration> = {},
): Iteration {
  return {
    fire,
    startedAt: CLOCK + fire * 10_000,
    status: "completed",
    calls,
    droppedCalls: 0,
    ...overrides,
  };
}
/** The keys a default load binds, so an expectation cannot drift from a constant. */
const SHORTCUTS = defaultShortcuts(process.platform);

/** A source stand-in: rows to list, tails to read, stops to record. */
/** A source stand-in: rows to list, tails to read, stops to record. */
class FakeSource implements PanelSource {
  /** The session the panel belongs to; a row tagged otherwise came from elsewhere. */
  readonly sessionId = "mine0000-0000-4000-8000-000000000000";
  /** The keys the hint above the keys names; a test may swap in a configured pair. */
  shortcuts = defaultShortcuts(process.platform);
  rows: PanelTaskView[] = [];
  /** Roots of the other sessions in the same checkout, tagged with their session. */
  otherRows: PanelTaskView[] = [];
  readonly tails = new Map<string, OutputTail | Error>();
  wakeSourceRows: PanelWakeSource[] = [];
  readonly stopped: string[] = [];
  readonly tailed: string[] = [];
  /** The session each tail was asked for; undefined means this panel's own. */
  readonly tailedFrom: Array<string | undefined> = [];
  listCalls = 0;

  async list(): Promise<readonly PanelTaskView[]> {
    this.listCalls += 1;
    return this.rows;
  }

  async others(): Promise<readonly PanelTaskView[]> {
    return this.otherRows;
  }

  async wakeSources(): Promise<readonly PanelWakeSource[]> {
    return this.wakeSourceRows;
  }

  /** Prompt files by loop id, as the loop's own store hands them over. */
  readonly prompts = new Map<string, PromptPreview>();
  readonly prompted: string[] = [];

  async prompt(id: string): Promise<PromptPreview | undefined> {
    this.prompted.push(id);
    return this.prompts.get(id);
  }

  async tail(id: string, sessionId?: string): Promise<OutputTail | undefined> {
    this.tailed.push(id);
    this.tailedFrom.push(sessionId);
    const answer = this.tails.get(id);
    if (answer instanceof Error) throw answer;
    return answer ?? { text: "", lines: 0, truncated: false };
  }

  async stop(id: string): Promise<PanelStopResult | undefined> {
    this.stopped.push(id);
    const row = this.rows.find((candidate) => candidate.task.id === id);
    if (row === undefined) return undefined;
    return { outcome: "killed", view: row };
  }
  readonly reran: string[] = [];

  /** Rerunning answers with a new row; the old one stays, as the store's would. */
  async rerun(id: string): Promise<PanelTaskView | undefined> {
    this.reran.push(id);
    const row = this.rows.find((candidate) => candidate.task.id === id);
    if (row === undefined || row.task.kind !== "process") return undefined;
    return { ...row, task: { ...row.task, id: `${id}2`, name: `${row.task.name} again` } };
  }
}

interface Opened {
  readonly panel: TasksPanel;
  readonly source: FakeSource;
  readonly done: ReturnType<typeof vi.fn>;
  drawn(): string;
  /** The frame at another width, for the panes narrower than {@link WIDTH}. */
  render(width: number): string[];
}

/**
 * A theme that adds no markup: the panel's width math sees real glyph widths, so
 * a test can narrow a row and watch what makes way. Colours are asserted through
 * {@link recordingTheme} instead, where the tag overhead would skew the row.
 */
/** A theme that keeps the text plain but records every colour it was asked for. */
function recordingTheme(): { theme: Theme; painted: Array<{ colour: string; text: string }> } {
  const painted: Array<{ colour: string; text: string }> = [];
  const style = (colour: string, text: string): string => {
    painted.push({ colour, text });
    return text;
  };
  const theme = {
    fg: style,
    bg: style,
    bold: (text: string) => text,
    italic: (text: string) => text,
    underline: (text: string) => text,
    inverse: (text: string) => text,
    strikethrough: (text: string) => text,
  } as unknown as Theme;
  return { theme, painted };
}

function openPanel(
  source: FakeSource,
  now: () => number = () => 13_000,
  theme: Theme = plainTheme(),
  rows = DEFAULT_RENDER_ROWS,
): Opened {
  const done = vi.fn();
  const panel = new TasksPanel({
    // The rows are pi's to give: the overlay keeps the first rows it is handed,
    // so a panel that draws more loses its own bottom.
    tui: { requestRender: () => undefined, terminal: { rows } },
    theme,
    done,
    source,
    // Tests advance the panel by hand; the live timer would only add races.
    refreshMs: 0,
    // A pinned clock keeps the ages on rows and in details exact.
    now,
  });
  return {
    panel,
    source,
    done,
    drawn: () => panel.render(WIDTH).join("\n"),
    render: (width) => panel.render(width),
  };
}

/**
 * Open the panel and walk to a page with the key a reader presses, so the tab
 * machinery is exercised rather than bypassed.
 */
async function openOn(
  tab: PanelTab,
  source: FakeSource,
  now: () => number = () => 13_000,
  theme: Theme = plainTheme(),
): Promise<Opened> {
  const opened = openPanel(source, now, theme);
  await opened.panel.settle();
  opened.panel.handleInput(tabKey(tab));
  return opened;
}

/** The number key that opens `tab` from wherever the panel stands. */
function tabKey(tab: PanelTab): string {
  return String(PANEL_TABS.indexOf(tab) + 1);
}

/**
 * `f` walks `PANEL_FILTERS` in one direction and only one, so a filter is reached by
 * pressing it that many times from where the panel actually stands — read off the
 * panel, never assumed from the default.
 */
function pressFilter(panel: TasksPanel, choice: PanelFilter): void {
  const from = PANEL_FILTERS.indexOf(panel.filter);
  const count =
    (PANEL_FILTERS.indexOf(choice) - from + PANEL_FILTERS.length) % PANEL_FILTERS.length;
  for (let index = 0; index < count; index += 1) panel.handleInput("f");
}

// The remembered page outlives a panel, which is the point of it; each test still
// wants the panel a first-time reader gets.
beforeEach(() => {
  rememberPanelTab("processes");
});
/** Output lines named `output-01` … `output-NN`, oldest first. */
function numberedOutput(count: number): string[] {
  return Array.from(
    { length: count },
    (_, index) => `output-${String(index + 1).padStart(2, "0")}`,
  );
}

/** A creation prompt long enough that drawing it would push the iterations off the page. */
function longSeedPrompt(): string {
  return Array.from({ length: 40 }, (_, index) => `seed line ${index + 1}`).join("\n");
}

function tailOf(lines: string[]): OutputTail {
  return { text: lines.join("\n"), lines: lines.length, truncated: false };
}

function expectNoHexColour(drawn: string): void {
  // Colours come from theme tokens only; a hex literal would bypass the user's palette.
  expect(drawn).not.toMatch(/#[0-9a-fA-F]{6}/);
}

/** The drawn screen without the fake theme's tags, for assertions on plain text. */
function plain(text: string): string {
  return text.replace(/<\/?[a-zA-Z]+>/g, "");
}

describe("task list", () => {
  it("lists tasks most recently changed first, with kind, name, id, status, elapsed and size", async () => {
    const source = new FakeSource();
    source.rows = [
      view("older1", { name: "older build", createdAt: 1_000 }, 2_000, 512),
      view("newer1", { name: "newer build", createdAt: 9_000 }, 3_500, 1536),
    ];
    const { panel, drawn } = openPanel(source);
    await panel.settle();

    const lines = drawn().split("\n");
    const newer = lines.findIndex((line) => line.includes("newer build"));
    const older = lines.findIndex((line) => line.includes("older build"));

    expect(newer).toBeGreaterThan(-1);
    expect(older).toBeGreaterThan(newer);
    expect(drawn()).toContain("newer1");
    expect(lines[newer]).toContain("· proc running");
    expect(drawn()).toContain("running");
    expect(drawn()).toContain("3.5s");
    expect(drawn()).toContain("1.5 KiB");
    expectNoHexColour(drawn());

    panel.dispose();
  });

  it("explains an empty session instead of drawing a blank box", async () => {
    const { panel, drawn } = openPanel(new FakeSource());
    await panel.settle();

    expect(drawn()).toContain("No processes here");
    expect(drawn()).toContain("pretty_task_bg_run");
    expect(
      drawn()
        .split("\n")
        .filter((line) => line.trim().length > 0).length,
    ).toBeGreaterThan(2);

    panel.dispose();
  });

  it("paints a finished task's status in the theme's own colour", async () => {
    const source = new FakeSource();
    source.rows = [view("done01", { status: "failed" })];
    const { theme, painted } = recordingTheme();
    const { panel, drawn } = openPanel(source, () => 13_000, theme);
    await panel.settle();

    // The drawer paints whatever it was asked to; the render is what asks it.
    expectNoHexColour(drawn());
    // The row's marker and status word take the palette's colour for a failure.
    expect(painted).toContainEqual({ colour: "error", text: "●" });

    panel.dispose();
  });
});

describe("the command in front", () => {
  it("names the shortcut above the keys while pi waits on one", async () => {
    const source = Object.assign(new FakeSource(), {
      waiting: () => ({ foreground: 1, blocked: 0, wait: 0 }),
    });
    const { panel, drawn } = openPanel(source, () => 13_000);
    await panel.settle();

    // Not a row: a foreground run has no record yet, so the hint is all it gets.
    expect(drawn()).toContain("1 command in front");
    expect(drawn()).toContain(SHORTCUTS.release.label);

    panel.dispose();
  });

  it("says how many are waiting, and draws nothing when none is", async () => {
    let inFront = 2;
    const source = Object.assign(new FakeSource(), {
      waiting: () => ({ foreground: inFront, blocked: 0, wait: 0 }),
    });
    const { panel, drawn } = openPanel(source, () => 13_000);
    await panel.settle();
    expect(drawn()).toContain("2 commands in front");

    inFront = 0;
    await panel.settle();
    expect(drawn()).not.toContain("in front");

    panel.dispose();
  });

  it("stays out of the frame for a source that cannot see foreground runs", async () => {
    // A read-only view — another session's store, or the panel of a build without
    // the takeover — must not advertise a key it does not have.
    const { panel, drawn } = openPanel(new FakeSource(), () => 13_000);
    await panel.settle();

    expect(drawn()).not.toContain(SHORTCUTS.release.label);

    panel.dispose();
  });

  it("advertises the key for blocked calls alone, and counts both kinds together", async () => {
    // Since ADR-0025 the key also lets a blocked call go, and that has nothing to do
    // with the takeover being on — so the hint no longer needs a foreground count.
    const source = Object.assign(new FakeSource(), {
      waiting: () => ({ foreground: 0, blocked: 1, wait: 0 }),
    });
    const blockedOnly = openPanel(source, () => 13_000);
    await blockedOnly.panel.settle();
    expect(blockedOnly.drawn()).toContain("1 blocked call");
    expect(blockedOnly.drawn()).toContain(`${SHORTCUTS.release.label} lets it go`);
    blockedOnly.panel.dispose();

    const both = Object.assign(new FakeSource(), {
      waiting: () => ({ foreground: 1, blocked: 2, wait: 0 }),
    });
    const mixed = openPanel(both, () => 13_000);
    await mixed.panel.settle();
    expect(mixed.drawn()).toContain("1 command in front, 2 blocked calls");
    expect(mixed.drawn()).toContain(`${SHORTCUTS.release.label} lets one go`);
    mixed.panel.dispose();
  });

  it("counts a bg_wait, which the hint never showed before", async () => {
    // The hint used to add up two kinds by hand, so a turn held by `pretty_task_bg_wait`
    // showed no hint at all even though the release key lets it go (ticket #71).
    const source = Object.assign(new FakeSource(), {
      waiting: () => ({ foreground: 0, blocked: 0, wait: 1 }),
    });
    const { panel, drawn } = openPanel(source, () => 13_000);
    await panel.settle();

    expect(drawn()).toContain("1 running wait");
    expect(drawn()).toContain(`${SHORTCUTS.release.label} lets it go`);

    panel.dispose();
  });
});

describe("detail view", () => {
  it("opens on Enter with a process task's metadata and its last 12 output lines", async () => {
    const source = new FakeSource();
    source.rows = [
      view(
        "build1",
        {
          name: "nightly build",
          command: "node build.js --nightly",
          pid: 4242,
          status: "failed",
          exitCode: 3,
          error: "exited with code 3",
          endedAt: 9_000,
          outputBytes: 4400,
        },
        5000,
        4400,
      ),
    ];
    source.tails.set("build1", tailOf(numberedOutput(20)));
    const { panel, drawn } = openPanel(source);
    await panel.settle();

    // The panel opens on every status, so the finished build is already listed:
    // Enter opens history without asking the filter first.
    await panel.settle();
    panel.handleInput(ENTER);
    await panel.settle();

    expect(drawn()).toContain("nightly build");
    expect(drawn()).toContain("node build.js --nightly");
    expect(drawn()).toContain("4242");
    expect(drawn()).toContain("Exit code");
    expect(drawn()).toContain("exited with code 3");
    expect(drawn()).toContain("build1");

    // Exactly the visible window: the twelfth line back is shown, the thirteenth is not.
    const visible = DETAIL_OUTPUT_LINES;
    expect(drawn()).toContain(`output-${String(20).padStart(2, "0")}`);
    expect(drawn()).toContain(`output-${String(20 - visible + 1).padStart(2, "0")}`);
    expect(drawn()).not.toContain(`output-${String(20 - visible).padStart(2, "0")}`);
    expect(drawn()).toContain("4.3 KiB");
    expectNoHexColour(drawn());

    panel.dispose();
  });

  it("freezes the tail when scrolled up and resumes following on r", async () => {
    const source = new FakeSource();
    source.rows = [view("build1", { name: "nightly build" })];
    source.tails.set("build1", tailOf(numberedOutput(20)));
    const { panel, drawn } = openPanel(source);
    await panel.settle();
    panel.handleInput(ENTER);
    await panel.settle();

    panel.handleInput(UP);
    panel.handleInput(UP);
    await panel.settle();
    const frozen = drawn();
    // Two lines up: the window ends two lines above the newest.
    expect(frozen).toContain("output-18");
    expect(frozen).not.toContain("output-19");
    expect(frozen).toContain("r follows");

    // New output arrives; the frozen view must not move under the reader.
    source.tails.set("build1", tailOf(numberedOutput(24)));
    await panel.refresh();
    expect(drawn()).toBe(frozen);
    expect(drawn()).not.toContain("output-23");

    panel.handleInput("r");
    await panel.settle();
    expect(drawn()).toContain("following");
    expect(drawn()).toContain("output-24");
    expect(drawn()).not.toContain("output-12");

    panel.dispose();
  });

  it("scrolls back to the top and never past it", async () => {
    const source = new FakeSource();
    source.rows = [view("build1")];
    source.tails.set("build1", tailOf(numberedOutput(20)));
    const { panel, drawn } = openPanel(source);
    await panel.settle();
    panel.handleInput(ENTER);
    await panel.settle();

    for (let step = 0; step < 50; step += 1) panel.handleInput(UP);
    await panel.settle();
    expect(drawn()).toContain("output-01");
    expect(drawn()).toContain("output-12");
    expect(drawn()).not.toContain("output-13");

    // Down at the bottom follows again.
    for (let step = 0; step < 50; step += 1) panel.handleInput(DOWN);
    await panel.settle();
    expect(drawn()).toContain("following");
    expect(drawn()).toContain("output-20");

    panel.dispose();
  });

  it("shows a task whose output file is gone as having no output yet", async () => {
    const source = new FakeSource();
    source.rows = [view("gone01", { name: "missing output" })];
    // The store answers a missing file with an empty tail, as readOutputTail does.
    source.tails.set("gone01", { text: "", lines: 0, truncated: false });
    const { panel, drawn } = openPanel(source);
    await panel.settle();
    panel.handleInput(ENTER);
    await panel.settle();

    expect(drawn()).toContain("missing output");
    expect(drawn()).toContain("no output yet");

    panel.dispose();
  });

  it("keeps the detail readable when the output cannot be read at all", async () => {
    const source = new FakeSource();
    source.rows = [view("deny01", { name: "denied output" })];
    source.tails.set("deny01", new Error("EACCES: permission denied"));
    const { panel, drawn } = openPanel(source);
    await panel.settle();

    panel.handleInput(ENTER);
    await panel.settle();

    expect(drawn()).toContain("denied output");
    expect(drawn()).toContain("output unavailable");
    expect(drawn()).toContain("EACCES");

    panel.dispose();
  });

  it("returns to the list on the left arrow", async () => {
    const source = new FakeSource();
    source.rows = [view("build1", { name: "nightly build" })];
    const { panel, drawn } = openPanel(source);
    await panel.settle();
    panel.handleInput(ENTER);
    await panel.settle();

    panel.handleInput(LEFT);
    await panel.settle();

    expect(drawn()).toContain("nightly build");
    expect(drawn()).toContain("Enter logs");

    panel.dispose();
  });
});

describe("stopping and closing", () => {
  it("stops the selected task with k, through the source only", async () => {
    const source = new FakeSource();
    source.rows = [
      view("older1", { name: "older build", createdAt: 1_000 }),
      view("newer1", { name: "newer build", createdAt: 9_000 }),
    ];
    const { panel, drawn } = openPanel(source);
    await panel.settle();

    panel.handleInput("k");
    await panel.settle();

    expect(source.stopped).toEqual(["newer1"]);
    expect(drawn()).toContain("newer1");

    panel.dispose();
  });

  it("reports that a task had already finished instead of pretending to kill it", async () => {
    const source = new FakeSource();
    source.rows = [view("done01", { name: "finished build" })];
    source.stop = async (id: string): Promise<PanelStopResult | undefined> => {
      source.stopped.push(id);
      return undefined;
    };
    const { panel, drawn } = openPanel(source);
    await panel.settle();

    panel.handleInput("k");
    await panel.settle();

    expect(drawn()).toContain("no such task");

    panel.dispose();
  });

  const CLOSE = "\x1bq";

  it("closes on x from the list, and on alt+q from a detail view", async () => {
    const source = new FakeSource();
    source.rows = [view("build1")];
    const { panel, done } = openPanel(source);
    await panel.settle();

    panel.handleInput(ENTER);
    await panel.settle();
    panel.handleInput("x");

    expect(done).not.toHaveBeenCalled();

    panel.handleInput(CLOSE);
    expect(done).toHaveBeenCalledTimes(1);
    panel.dispose();

    const second = openPanel(new FakeSource());
    await second.panel.settle();
    second.panel.handleInput("x");
    expect(second.done).toHaveBeenCalledTimes(1);
    second.panel.dispose();
  });

  it("treats x as a query character while a search is being typed", async () => {
    const source = new FakeSource();
    source.rows = [view("bg-a1b2c", { name: "xenon build" }), view("bg-b2c3d", { name: "lint" })];
    const { panel, done, drawn } = openPanel(source);
    await panel.settle();

    panel.handleInput("/");
    panel.handleInput("x");
    await panel.settle();

    expect(done).not.toHaveBeenCalled();
    expect(plain(drawn())).toContain("xenon build");
    expect(plain(drawn())).not.toContain("lint ");
    panel.dispose();
  });
});

it("stops every row on the open page on a, one source call per task", async () => {
  const source = new FakeSource();
  source.rows = [view("first1"), view("second"), loopView("loop01")];
  const { panel, drawn } = openPanel(source);
  await panel.settle();

  panel.handleInput("a");
  await panel.settle();

  // `a` acts on what the page lists: the loop keeps running from here (ADR-0012).
  expect(source.stopped.sort()).toEqual(["first1", "second"]);
  expect(drawn()).toContain("stopped 2 tasks");

  panel.dispose();
});

describe("the three pages", () => {
  /** One record of each kind, so every page has something of its own to list. */
  function threeKinds(): FakeSource {
    const source = new FakeSource();
    source.rows = [
      view("bg-build", { name: "web build", createdAt: 1_000 }),
      loopView("lp-review", { name: "nightly review", createdAt: 2_000 }),
      chainView("ch-deploy", { name: "deploy queue", createdAt: 3_000 }),
    ];
    return source;
  }

  it("opens on Processes and lists no other page's root", async () => {
    const { panel, drawn } = openPanel(threeKinds());
    await panel.settle();

    expect(plain(drawn())).toContain("1 Processes");
    expect(drawn()).toContain("web build");
    expect(drawn()).not.toContain("nightly review");
    expect(drawn()).not.toContain("deploy queue");

    panel.dispose();
  });

  it("switches pages on 1, 2 and 3, and washes the open one in the band", async () => {
    const { theme, painted } = recordingTheme();
    const { panel, drawn } = openPanel(threeKinds(), () => 13_000, theme);
    await panel.settle();

    panel.handleInput("2");
    expect(drawn()).toContain("nightly review");
    expect(drawn()).not.toContain("web build");
    // The band washes the open page's label (with its live count) and leaves the
    // others alone.
    const washed = painted
      .filter((stroke) => stroke.colour === "selectedBg")
      .map((stroke) => stroke.text);
    expect(washed.join("")).toContain(" 2 Loops ");
    expect(washed.join("")).not.toContain(" 1 Processes ");

    panel.handleInput("3");
    expect(drawn()).toContain("deploy queue");
    expect(drawn()).not.toContain("nightly review");

    panel.handleInput("1");
    expect(drawn()).toContain("web build");

    panel.dispose();
  });

  it("paints the selected row's secondary cells in text and unselected ones in muted", async () => {
    const { theme, painted } = recordingTheme();
    const source = new FakeSource();
    source.rows = [view("bg-aaaa1"), view("bg-bbbb2")];
    const { panel } = openPanel(source, () => 13_000, theme);
    await panel.settle();
    panel.render(WIDTH);

    const colourOf = (id: string): string[] =>
      painted.filter((stroke) => stroke.text.trim() === id).map((stroke) => stroke.colour);
    expect(colourOf("bg-aaaa1")).toContain("text");
    expect(colourOf("bg-aaaa1")).not.toContain("muted");
    expect(colourOf("bg-bbbb2")).toContain("muted");
    expect(colourOf("bg-bbbb2")).not.toContain("text");

    panel.dispose();
  });

  it("walks the pages with tab and wraps from the last one to the first", async () => {
    const { panel, drawn } = openPanel(threeKinds());
    await panel.settle();

    panel.handleInput("\t");
    expect(drawn()).toContain("nightly review");
    panel.handleInput("\t");
    expect(drawn()).toContain("deploy queue");
    panel.handleInput("\t");
    expect(drawn()).toContain("web build");

    panel.dispose();
  });

  it("leaves a detail view for the page a tab key names", async () => {
    const { panel, drawn } = openPanel(threeKinds());
    await panel.settle();

    panel.handleInput(ENTER);
    expect(plain(drawn())).toContain("Command:");

    // A tab key leaves any view: the page's list, not its detail, is where it lands.
    panel.handleInput("2");
    expect(drawn()).toContain("nightly review");
    expect(drawn()).not.toContain("web build");
    panel.handleInput(ENTER);
    expect(plain(drawn())).toContain("Schedule:");
    panel.dispose();
  });

  it("reopens on the page the reader left", async () => {
    const first = openPanel(threeKinds());
    await first.panel.settle();
    first.panel.handleInput("3");
    first.panel.dispose();

    const second = openPanel(threeKinds());
    await second.panel.settle();
    expect(second.drawn()).toContain("deploy queue");
    expect(second.drawn()).not.toContain("web build");

    second.panel.dispose();
  });

  it("gives a page with nothing of its kind its own words", async () => {
    const source = new FakeSource();
    source.rows = [view("bg-build", { name: "web build" })];
    const { panel, drawn } = await openOn("chains", source);

    expect(drawn()).toContain("No chains here");

    panel.dispose();
  });

  it("reaches no row of another page, whichever page the query was typed on", async () => {
    const { panel, drawn } = openPanel(threeKinds());
    await panel.settle();

    panel.handleInput("/");
    for (const character of "deploy") panel.handleInput(character);
    // No process row answers to `deploy`, and the chain on another page is not
    // allowed to answer for it either (ADR-0012).
    expect(drawn()).toContain("Nothing on this page matches the search");
    expect(plain(drawn())).not.toContain("deploy queue");

    // Leaving search keeps the query; the page it names is reached by a page key.
    panel.handleInput("\x1bq");
    panel.handleInput("3");
    expect(plain(drawn())).toContain("deploy queue");

    // While the query is being typed, a digit is a character of it, not a page key.
    panel.handleInput("/");
    panel.handleInput("3");
    expect(plain(drawn())).toContain("search: deploy3");

    panel.dispose();
  });

  it("holds the selected row across a refresh and a narrower screen", async () => {
    const source = new FakeSource();
    source.rows = [
      view("bg-aaaaa", { name: "first build", updatedAt: 1_000 }),
      view("bg-bbbbb", { name: "second build", updatedAt: 2_000 }),
      view("bg-ccccc", { name: "third build", updatedAt: 3_000 }),
    ];
    const { panel } = openPanel(source, () => 13_000, plainTheme());
    await panel.settle();

    panel.handleInput(DOWN);
    await panel.settle();
    const selected = (): string | undefined =>
      panel
        .render(WIDTH)
        .find((line) => line.includes("›"))
        ?.split(/\s+/)
        .find((word) => word.startsWith("bg-"));

    expect(selected()).toBe("bg-bbbbb");

    // The store answers in a new order; the reader's row is still the one marked.
    source.rows = [
      source.rows[0] as PanelTaskView,
      { ...(source.rows[1] as PanelTaskView), task: { ...(source.rows[1] as PanelTaskView).task } },
      {
        ...(source.rows[2] as PanelTaskView),
        task: { ...(source.rows[2] as PanelTaskView).task, updatedAt: 50_000 },
      },
    ];
    await panel.refresh();
    expect(selected()).toBe("bg-bbbbb");

    // Narrowing the screen must not reorder a filtered list either.
    const order = (width: number): string[] =>
      panel
        .render(width)
        .filter((line) => line.includes("build"))
        .map((line) => line.split(/\s+/).find((word) => word.startsWith("bg-")) ?? "");
    expect(order(70)).toEqual(order(100));

    panel.dispose();
  });

  it("keeps the selected row on screen when a query lifts it above the scroll", async () => {
    const source = new FakeSource();
    source.rows = Array.from({ length: 13 }, (_, index) =>
      view(`bg-000${String(index).padStart(2, "0")}`, {
        name: `task ${index}`,
        updatedAt: 1_000 + index,
      }),
    );
    source.rows.push(view("bg-00013", { name: "zebra", updatedAt: 1_000 }));
    const { panel, drawn } = openPanel(source, () => 13_000, plainTheme());
    await panel.settle();

    // Walk to the oldest row, which scrolls the list down.
    for (let step = 0; step < 13; step += 1) panel.handleInput(DOWN);
    await panel.settle();

    panel.handleInput("/");
    for (const character of "zeb") panel.handleInput(character);
    await panel.settle();

    const row = drawn()
      .split("\n")
      .find((line) => line.includes("zebra"));
    expect(row).toBeDefined();
    expect(row).toContain("›");
    expect(row).toContain("bg-00013");

    panel.dispose();
  });

  it("hands the recency order back when the query empties, selection unchanged", async () => {
    const source = new FakeSource();
    source.rows = [
      view("bg-aaaaa", { name: "deploy-bg", updatedAt: 1_000 }),
      view("bg-bbbbb", { name: "debug", updatedAt: 9_000 }),
    ];
    const { panel } = openPanel(source, () => 13_000, plainTheme());
    await panel.settle();

    const order = (): string[] =>
      panel
        .render(WIDTH)
        .filter((line) => line.includes("bg-"))
        .map((line) => line.split(/\s+/).find((word) => word.startsWith("bg-")) ?? "");
    expect(order()).toEqual(["bg-bbbbb", "bg-aaaaa"]);

    // Hold the older row, then let a query that prefers it rewrite the order.
    panel.handleInput(DOWN);
    await panel.settle();
    panel.handleInput("/");
    for (const character of "dbg") panel.handleInput(character);
    await panel.settle();

    // Deleting the query must not reshuffle the list around the held selection.
    for (let step = 0; step < 3; step += 1) panel.handleInput("\u007f");
    await panel.settle();

    expect(order()).toEqual(["bg-bbbbb", "bg-aaaaa"]);
    const selected = panel
      .render(WIDTH)
      .find((line) => line.includes("›"))
      ?.split(/\s+/)
      .find((word) => word.startsWith("bg-"));
    expect(selected).toBe("bg-aaaaa");

    panel.dispose();
  });
});

describe("loop tasks in the list", () => {
  it("draws a loop row with its fire count and next fire, and no output size", async () => {
    const source = new FakeSource();
    const lastFireAt = CLOCK;
    source.rows = [
      loopView(
        "loop01",
        {
          name: "review loop",
          createdAt: 9_000,
          fires: 5,
          lastFireAt,
          iterations: [iterationOf(4), iterationOf(5)],
          droppedIterations: 3,
        },
        12_000,
        4_000,
      ),
      view("build1", { name: "nightly build", createdAt: 1_000 }, 5000, 1536),
    ];
    const { panel, drawn } = await openOn("loops", source);

    const lines = drawn().split("\n");
    const loopRow = lines.find((line) => line.includes("review loop"));
    if (loopRow === undefined) throw new Error("the loop row must render");

    // A loop keeps no output file, so its row carries the schedule's numbers; the
    // dropped iterations and the last fire's wall-clock time live in the detail.
    expect(loopRow).toContain("llm");
    expect(loopRow).toContain("5 fires");
    expect(loopRow).toContain("next 4.0s");
    expect(loopRow).not.toContain("KiB");
    // The process belongs to its own page, which is where its size is drawn.
    expect(drawn()).not.toContain("nightly build");

    panel.dispose();
  });

  it("counts a prompt loop's failed fires beside the count, and drops it once one is healthy", async () => {
    const source = new FakeSource();
    source.rows = [
      loopView(
        "loop01",
        {
          name: "review loop",
          fires: 4,
          consecutiveFailures: 2,
          lastError: "529 overloaded_error",
          lastFailureAt: CLOCK,
        },
        12_000,
        4_000,
      ),
    ];
    const { panel, drawn } = await openOn("loops", source);
    await panel.settle();

    const row = (): string => {
      const line = drawn()
        .split("\n")
        .find((candidate) => candidate.includes("review loop"));
      if (line === undefined) throw new Error("the loop row must render");
      return line;
    };
    // A prompt loop's fire fails once the provider gives up on its turn, so its row
    // counts the run the way a command loop's does (ticket #46, ADR-0017).
    expect(row()).toContain("2 failed");
    expect(row()).toContain("4 fires");

    // The next turn finished: a healthy fire is the round that clears the streak, and
    // the row stops saying anything about failures.
    source.rows = [
      loopView("loop01", { name: "review loop", fires: 5, consecutiveFailures: 0 }, 12_000, 10_000),
    ];
    // The store is read again the way the panel's own tick reads it.
    await panel.refresh();
    expect(row()).toContain("5 fires");
    expect(row()).not.toContain("failed");

    panel.dispose();
  });

  it("gives up a prompt loop's fire count before its failure streak", async () => {
    const source = new FakeSource();
    source.rows = [
      loopView("loop01", { name: "review loop", fires: 4, consecutiveFailures: 2 }, 12_000, 4_000),
    ];
    const { panel } = await openOn("loops", source, () => 13_000, plainTheme());
    await panel.settle();

    const rowAt = (width: number): string => {
      const line = panel.render(width).find((candidate) => candidate.includes("review loop"));
      if (line === undefined) throw new Error("the loop row must render");
      return line;
    };
    // The count is the cheap half of the state and the streak is the load-bearing one:
    // a row that kept `4 fires` and dropped `2 failed` would show a failing loop as a
    // working one at the width a reader is skimming (spec story 10, ticket #50).
    const widths = [100, 96, 92, 88, 84, 80, 76, 72, 68, 64];
    const rows = widths.map((width) => rowAt(width));
    for (const row of rows) if (row.includes("fires")) expect(row).toContain("failed");
    // And the property is not vacuous here: on some of them the streak stands alone.
    expect(rows.some((row) => row.includes("failed") && !row.includes("fires"))).toBe(true);

    panel.dispose();
  });

  it("opens a loop without asking the source for an output tail", async () => {
    const source = new FakeSource();
    source.rows = [loopView("loop01", { name: "review loop" })];
    const { panel } = await openOn("loops", source);

    panel.handleInput(ENTER);
    await panel.settle();

    expect(source.tailed).toEqual([]);

    panel.dispose();
  });
});

describe("the loop detail view", () => {
  it("shows the schedule, fire counts, next fire and iterations newest first", async () => {
    const source = new FakeSource();
    const lastFireAt = CLOCK + 30_000;
    source.rows = [
      loopView(
        "loop01",
        {
          name: "review loop",
          schedule: "10s",
          prompt: "review the diff and report",
          fires: 5,
          maxFires: 10,
          lastFireAt,
          nextFireAt: lastFireAt + 10_000,
          iterations: [iterationOf(3), iterationOf(4), iterationOf(5)],
          droppedIterations: 2,
        },
        12_000,
        4_000,
      ),
    ];
    const { panel, drawn } = await openOn("loops", source);
    await panel.settle();

    panel.handleInput(ENTER);
    await panel.settle();

    const screen = drawn();
    expect(screen).toContain("review loop");
    expect(screen).toContain("prompt-loop");
    expect(screen).toContain("10s");
    expect(screen).toContain("5 / 10");
    expect(screen).not.toContain("review the diff and report");
    expect(screen).toContain(formatClockTime(lastFireAt + 10_000));
    expect(screen).toContain("in 4.0s");
    expect(screen).toContain("3 kept · 2 older dropped");
    expect(screen.indexOf("fire 5")).toBeLessThan(screen.indexOf("fire 3"));

    panel.dispose();
  });

  it("previews the prompt file's path, three lines and time, so the iterations stay on screen", async () => {
    const source = new FakeSource();
    const changedAt = CLOCK + 5_000;
    const path = "/work/.pi/tasks/session/prompts/loop01.md";
    source.prompts.set("loop01", {
      path,
      lines: ["review the diff", "then run the tests", "and report the failures"],
      changedAt,
    });
    source.rows = [
      loopView("loop01", {
        name: "review loop",
        prompt: longSeedPrompt(),
        iterations: [iterationOf(1), iterationOf(2), iterationOf(3)],
      }),
    ];
    const { panel, drawn } = await openOn("loops", source);
    await panel.settle();

    panel.handleInput(ENTER);
    await panel.settle();

    const screen = drawn();
    // The path and the file's facts are read through the loop's own layer, once.
    expect(source.prompted).toEqual(["loop01"]);
    expect(screen).toContain(path);
    for (const line of ["review the diff", "then run the tests", "and report the failures"]) {
      expect(screen).toContain(line);
    }
    // The file's own time, in the same clock the `Updated` row above it uses.
    expect(screen).toContain(`changed ${formatClockTime(changedAt)}`);
    // The creation prompt is no longer the prompt, and it never eats the page.
    expect(screen).not.toContain("seed line 40");
    // The list the page is opened for survives the prompt block.
    expect(screen).toContain("fire 3");

    panel.dispose();
  });

  it("states dropped iterations even when no iteration record is left", async () => {
    const source = new FakeSource();
    source.rows = [loopView("loop01", { name: "review loop", fires: 40, droppedIterations: 40 })];
    const { panel, drawn } = await openOn("loops", source);
    await panel.settle();

    panel.handleInput(ENTER);
    await panel.settle();

    expect(drawn()).toContain("iterations · none kept · 40 older dropped");

    panel.dispose();
  });

  it("keeps the preview and says the edit was lost when the file was rebuilt", async () => {
    const source = new FakeSource();
    const changedAt = CLOCK + 5_000;
    const path = "/work/.pi/tasks/session/prompts/loop03.md";
    source.prompts.set("loop03", {
      path,
      lines: ["a fresh edit", "and a second line"],
      changedAt,
    });
    source.rows = [
      loopView("loop03", {
        name: "review loop",
        prompt: longSeedPrompt(),
        promptWarning:
          "The prompt file is missing; this fire used the creation prompt and rewrote the file.",
        iterations: [iterationOf(1)],
      }),
    ];
    const { panel, drawn } = await openOn("loops", source);
    await panel.settle();

    panel.handleInput(ENTER);
    await panel.settle();

    const screen = drawn();
    // The file reads fine again, so the preview and its clock are both real facts.
    expect(screen).toContain(path);
    expect(screen).toContain(`changed ${formatClockTime(changedAt)}`);
    expect(screen).toContain("a fresh edit");
    // But the fire that rebuilt it used the creation text, and the page says so:
    // a healthy-looking file must not hide the edit the fallback overwrote.
    expect(screen).toContain(
      "The prompt file is missing; this fire used the creation prompt and rewrote the file.",
    );

    panel.dispose();
  });

  it("keeps a preview's lines when the file's time is the only thing unknown", async () => {
    const source = new FakeSource();
    const path = "/work/.pi/tasks/session/prompts/loop05.md";
    // A read that worked and a stat that did not: the text is real, the clock is not.
    source.prompts.set("loop05", { path, lines: ["a real line"] });
    source.rows = [
      loopView("loop05", {
        name: "review loop",
        prompt: longSeedPrompt(),
        iterations: [iterationOf(1)],
      }),
    ];
    const { panel, drawn } = await openOn("loops", source);
    await panel.settle();

    panel.handleInput(ENTER);
    await panel.settle();

    const screen = drawn();
    expect(screen).toContain(path);
    expect(screen).toContain("a real line");
    // No time is invented, and the lines are not thrown away with it.
    expect(screen).not.toContain("changed ");

    panel.dispose();
  });

  it("says a blank prompt file is empty instead of drawing nothing", async () => {
    const source = new FakeSource();
    const changedAt = CLOCK + 5_000;
    const path = "/work/.pi/tasks/session/prompts/loop04.md";
    source.prompts.set("loop04", { path, lines: [], changedAt, problem: "is empty" });
    source.rows = [
      loopView("loop04", {
        name: "review loop",
        prompt: longSeedPrompt(),
        iterations: [iterationOf(1)],
      }),
    ];
    const { panel, drawn } = await openOn("loops", source);
    await panel.settle();

    panel.handleInput(ENTER);
    await panel.settle();

    const screen = drawn();
    // Nothing between the path and the time reads as a lost prompt, not an empty one.
    expect(screen).toContain(path);
    expect(screen).toContain(`changed ${formatClockTime(changedAt)}`);
    expect(screen).toContain("the prompt file is empty");

    panel.dispose();
  });

  it("keeps the prompt's path and says the record's warning when the file is gone", async () => {
    const source = new FakeSource();
    const path = "/work/.pi/tasks/session/prompts/loop02.md";
    source.prompts.set("loop02", { path, lines: [], problem: "is missing" });
    source.rows = [
      loopView("loop02", {
        name: "review loop",
        prompt: longSeedPrompt(),
        promptWarning: "The prompt file is missing; this fire used the creation prompt",
        iterations: [iterationOf(1)],
      }),
    ];
    const { panel, drawn } = await openOn("loops", source);
    await panel.settle();

    panel.handleInput(ENTER);
    await panel.settle();

    const screen = drawn();
    // The address is still a fact even when the text is not, and the record says why.
    expect(screen).toContain(path);
    expect(screen).toContain("The prompt file is missing; this fire used the creation prompt");
    // The record's warning already says it, so the file's own state is not repeated.
    expect(screen).not.toContain("the prompt file");
    // No time is invented for a file that could not be read.
    expect(screen).not.toContain("changed ");
    expect(screen).not.toContain("seed line 1");

    panel.dispose();
  });

  it("re-reads the prompt when a fire's page sends the reader back to its loop", async () => {
    const source = new FakeSource();
    const path = "/work/.pi/tasks/session/prompts/loop01.md";
    source.prompts.set("loop01", { path, lines: ["review the diff"], changedAt: CLOCK });
    source.rows = [
      loopView("loop01", {
        name: "review loop",
        prompt: longSeedPrompt(),
        iterations: [iterationOf(1)],
      }),
      view("bg-a1b2c", { name: "review loop #1", parentId: "loop01", fire: 1 }),
    ];
    const { panel, drawn } = await openOn("loops", source);
    await panel.settle();
    panel.handleInput(ENTER);
    await panel.settle();
    expect(source.prompted).toEqual(["loop01"]);

    // The fire it started is a page of its own, and a process has no prompt: the
    // block goes away with the loop's own page.
    panel.openProcessPage("bg-a1b2c", 1);
    await panel.settle();
    expect(drawn()).not.toContain("review the diff");

    panel.handleInput(LEFT);
    await panel.settle();

    // `←` reads the prompt again instead of waiting for the next tick, so the loop
    // page is whole the moment it is drawn rather than blank under its path.
    expect(source.prompted).toEqual(["loop01", "loop01"]);
    expect(drawn()).toContain(path);
    expect(drawn()).toContain("review the diff");

    panel.dispose();
  });

  // A fire is a full model call, so a turn that recorded no tool call is a fact a
  // reader weighs; only a second one in a row says the loop has stalled — the
  // first may be a turn that read files and thought before acting (ticket #49).
  it("states one empty fire plainly and marks the second in a row", async () => {
    const source = new FakeSource();
    source.rows = [
      loopView("loop01", {
        name: "review loop",
        fires: 3,
        iterations: [
          iterationOf(1, [callOf("c1", "bash", "npm test")]),
          iterationOf(2),
          iterationOf(3),
        ],
      }),
    ];
    const { panel, drawn } = await openOn("loops", source);
    await panel.settle();

    panel.handleInput(ENTER);
    await panel.settle();

    const rows = drawn().split("\n");
    const productive = rows.find((line) => line.includes("fire 1"));
    const first = rows.find((line) => line.includes("fire 2"));
    const second = rows.find((line) => line.includes("fire 3"));
    expect(productive).toContain("1 call");
    expect(productive).not.toContain("empty");
    expect(first).toContain("0 calls");
    expect(first).not.toContain("empty");
    expect(second).toContain("0 calls");
    expect(second).toContain("2 empty in a row");

    panel.dispose();
  });

  it("leaves two empty fires unmarked when a productive turn sits between them", async () => {
    const source = new FakeSource();
    source.rows = [
      loopView("loop01", {
        name: "review loop",
        fires: 3,
        iterations: [
          iterationOf(1),
          iterationOf(2, [callOf("c1", "read", "src/index.ts")]),
          iterationOf(3),
        ],
      }),
    ];
    const { panel, drawn } = await openOn("loops", source);
    await panel.settle();

    panel.handleInput(ENTER);
    await panel.settle();

    const rows = drawn().split("\n");
    for (const fire of [1, 3]) {
      const row = rows.find((line) => line.includes(`fire ${String(fire)}`));
      expect(row).toContain("0 calls");
      expect(row).not.toContain("empty");
    }

    panel.dispose();
  });

  it("counts the whole run of empty fires, not just the pair", async () => {
    const source = new FakeSource();
    source.rows = [
      loopView("loop01", {
        name: "review loop",
        fires: 4,
        iterations: [iterationOf(1), iterationOf(2), iterationOf(3), iterationOf(4)],
      }),
    ];
    const { panel, drawn } = await openOn("loops", source);
    await panel.settle();

    panel.handleInput(ENTER);
    await panel.settle();

    const rows = drawn().split("\n");
    expect(rows.find((line) => line.includes("fire 1"))).not.toContain("empty");
    expect(rows.find((line) => line.includes("fire 2"))).toContain("2 empty in a row");
    expect(rows.find((line) => line.includes("fire 3"))).toContain("3 empty in a row");
    expect(rows.find((line) => line.includes("fire 4"))).toContain("4 empty in a row");

    panel.dispose();
  });

  it("does not count a turn cut short as an empty fire", async () => {
    const source = new FakeSource();
    source.rows = [
      loopView("loop01", {
        name: "review loop",
        fires: 3,
        iterations: [
          iterationOf(1),
          iterationOf(2, [], { status: "aborted", endedAt: CLOCK + 12_000 }),
          iterationOf(3),
        ],
      }),
    ];
    const { panel, drawn } = await openOn("loops", source);
    await panel.settle();

    panel.handleInput(ENTER);
    await panel.settle();

    const rows = drawn().split("\n");
    // An abort is not evidence of a stall: the turn never got to work.
    expect(rows.find((line) => line.includes("fire 2"))).not.toContain("empty");
    expect(rows.find((line) => line.includes("fire 3"))).not.toContain("empty");

    panel.dispose();
  });

  // The row's `2 failed` is the loop's own count (ticket #46); the turn that
  // produced it is closed `completed`, because the turn did close. Saying the
  // same turn is `completed` on its own line contradicts the row (ticket #53),
  // so the page reads the end the settle recorded instead of the lifecycle word.
  it("reads a turn the provider gave up on as failed, not completed", async () => {
    const source = new FakeSource();
    source.rows = [
      loopView("loop01", {
        name: "review loop",
        fires: 1,
        consecutiveFailures: 2,
        iterations: [iterationOf(1, [], { end: "failed" })],
      }),
    ];
    const { panel, drawn } = await openOn("loops", source);
    await panel.settle();

    panel.handleInput(ENTER);
    await panel.settle();

    const fire = drawn()
      .split("\n")
      .find((line) => line.includes("fire 1"));
    expect(fire).toContain("failed");
    expect(fire).not.toContain("completed");

    panel.dispose();
  });

  it("does not count a turn the provider gave up on as an empty fire", async () => {
    const source = new FakeSource();
    source.rows = [
      loopView("loop01", {
        name: "review loop",
        fires: 2,
        consecutiveFailures: 2,
        iterations: [iterationOf(1, [], { end: "failed" }), iterationOf(2, [], { end: "failed" })],
      }),
    ];
    const { panel, drawn } = await openOn("loops", source);
    await panel.settle();

    panel.handleInput(ENTER);
    await panel.settle();

    // The turn made no call because the provider never let it work: marking it
    // as a stall would blame the loop for the provider's failure (ticket #53).
    const rows = drawn().split("\n");
    for (const fire of [1, 2]) {
      const line = rows.find((row) => row.includes(`fire ${String(fire)}`));
      expect(line).toContain("0 calls");
      expect(line).not.toContain("empty");
    }

    panel.dispose();
  });
  it("does not count a turn the provider never answered as an empty fire", async () => {
    const source = new FakeSource();
    source.rows = [
      loopView("loop01", {
        name: "review loop",
        fires: 2,
        iterations: [
          iterationOf(1, [], { end: "unobserved" }),
          iterationOf(2, [], { end: "unobserved" }),
        ],
      }),
    ];
    const { panel, drawn } = await openOn("loops", source);
    await panel.settle();

    panel.handleInput(ENTER);
    await panel.settle();

    // The turn made no call because the provider went silent: an empty fire is a
    // clean turn that chose not to act, and this one never got the choice (ticket 53).
    const rows = drawn().split("\n");
    for (const fire of [1, 2]) {
      const line = rows.find((row) => row.includes(`fire ${String(fire)}`));
      expect(line).toContain("0 calls");
      expect(line).not.toContain("empty");
    }

    panel.dispose();
  });

  it("prints the failed end of a turn on its own page, where it printed completed", async () => {
    const source = new FakeSource();
    source.rows = [
      loopView("loop01", {
        name: "review loop",
        fires: 1,
        consecutiveFailures: 1,
        iterations: [iterationOf(1, [], { end: "failed", endedAt: CLOCK + 12_000 })],
      }),
    ];
    const { panel, drawn } = await openOn("loops", source, () => 13_000, plainTheme());
    await panel.settle();
    panel.handleInput(ENTER);
    await panel.settle();
    panel.handleInput(ENTER);
    await panel.settle();

    const text = drawn();
    expect(text).toContain("Status");
    expect(text).toContain("failed");
    expect(text).not.toContain("completed");

    panel.dispose();
  });

  it("prints the provider retry a fire is on, with the status the failure carried", async () => {
    const source = new FakeSource();
    source.rows = [
      loopView("loop01", {
        name: "review loop",
        fires: 1,
        iterations: [
          iterationOf(1, [], {
            status: "running",
            retry: { attempt: 2, maxAttempts: 3, status: "529" },
          }),
        ],
      }),
    ];
    const { panel, drawn } = await openOn("loops", source);
    await panel.settle();

    // A fire that spent four attempts on a busy provider otherwise reads as one
    // slow turn (ticket #47).
    expect(drawn()).toContain("retry 2/4 · 529");
    // The retry gives way on a narrow row rather than crossing the border.
    expectFits(panel, 70);
    panel.dispose();
  });

  it("counts a retry's denominator as the attempts pi allows, not its retries", async () => {
    const source = new FakeSource();
    source.rows = [
      loopView("loop01", {
        name: "first failure",
        fires: 1,
        iterations: [
          iterationOf(1, [], {
            status: "running",
            retry: { attempt: 1, maxAttempts: 3, status: "529" },
          }),
        ],
      }),
      loopView("loop02", {
        name: "last failure",
        fires: 1,
        iterations: [
          iterationOf(1, [], {
            status: "running",
            // `attempt` counts every failed attempt, the first try included, while
            // `maxAttempts` is pi's retry budget: budget 3 plus the first try is
            // four attempts, and the fourth failure is the one pi gives up on.
            retry: { attempt: 4, maxAttempts: 3, status: "529" },
          }),
        ],
      }),
    ];
    const { panel, drawn } = await openOn("loops", source);
    await panel.settle();

    const rows = drawn().split("\n");
    expect(rows.find((line) => line.includes("first failure"))).toContain("retry 1/4 · 529");
    // The frame pi gave up on must not read beyond the denominator.
    expect(rows.find((line) => line.includes("last failure"))).toContain("retry 4/4 · 529");

    panel.dispose();
  });

  it("prints no retry once the turn it belonged to has settled", async () => {
    const source = new FakeSource();
    source.rows = [
      loopView("loop01", {
        name: "review loop",
        fires: 1,
        // A record that kept the field after its turn ended — a process that died
        // mid-turn — must not read as a retry in flight now.
        iterations: [iterationOf(1, [], { retry: { attempt: 3, maxAttempts: 3, status: "529" } })],
      }),
    ];
    const { panel, drawn } = await openOn("loops", source);
    await panel.settle();

    expect(drawn()).not.toContain("retry");

    panel.dispose();
  });

  it("names the retry a finished iteration was on, in its own page", async () => {
    const source = new FakeSource();
    source.rows = [
      loopView("loop01", {
        name: "review loop",
        fires: 1,
        iterations: [
          iterationOf(1, [callOf("c1", "bash", "npm test")], {
            retry: { attempt: 2, maxAttempts: 3, status: "529" },
          }),
        ],
      }),
    ];
    const { panel, drawn } = await openOn("loops", source);
    await panel.settle();
    panel.handleInput(ENTER);
    await panel.settle();
    panel.handleInput(ENTER);
    await panel.settle();

    const screen = drawn();
    expect(screen).toContain("Retry");
    expect(screen).toContain("retry 2/4 · 529");

    panel.dispose();
  });

  it("names the failure streak, the time and the error the provider gave up with", async () => {
    const source = new FakeSource();
    const lastFailureAt = CLOCK + 20_000;
    source.rows = [
      loopView(
        "loop01",
        {
          name: "review loop",
          fires: 4,
          consecutiveFailures: 2,
          lastError: "529 overloaded_error: the provider is busy",
          lastFailureAt,
          nextFireAt: lastFailureAt + 40_000,
        },
        12_000,
        40_000,
      ),
    ];
    const { theme, painted } = recordingTheme();
    const { panel, drawn } = await openOn("loops", source, () => 13_000, theme);
    await panel.settle();
    panel.handleInput(ENTER);
    await panel.settle();

    const screen = drawn();
    expect(screen).toContain("Failures:");
    expect(screen).toContain("2 in a row");
    // Wide page: the label column is twelve columns *with* its colon (model.ts:37),
    // so a longer label is chopped and its value glued on. This one is whole and the
    // value starts after the column, not on top of a lost colon.
    const failedAt = screen.split("\n").find((line) => line.includes("Failed at"));
    if (failedAt === undefined) throw new Error("the failed-at field must render");
    expect(failedAt).toMatch(/Failed at: +\d\d:\d\d:\d\d/);
    expect(screen).toContain("Last error:");
    expect(screen).toContain("529 overloaded_error: the provider is busy");
    // A failed turn is a failure like a command's, so its message takes the colour
    // the status already uses for one rather than the page's ordinary accent.
    expect(painted).toContainEqual({
      colour: STATUS_COLOUR.failed,
      text: "529 overloaded_error: the provider is busy",
    });
    // The wait the streak pushed out says why it is longer than the expression.
    expect(screen).toContain("backoff");

    panel.dispose();
  });

  it("says nothing about failures on a loop whose fires finished", async () => {
    const source = new FakeSource();
    source.rows = [loopView("loop01", { name: "review loop", fires: 3 }, 12_000, 10_000)];
    const { theme, painted } = recordingTheme();
    const { panel, drawn } = await openOn("loops", source, () => 13_000, theme);
    await panel.settle();
    panel.handleInput(ENTER);
    await panel.settle();

    const screen = drawn();
    expect(screen).not.toContain("Failures:");
    expect(screen).not.toContain("Last error");
    expect(screen).not.toContain("backoff");
    // A healthy loop paints no error at all, so nothing wears the failure colour.
    expect(painted.filter((entry) => entry.colour === STATUS_COLOUR.failed)).toEqual([]);

    panel.dispose();
  });

  it("opens an iteration with its tool calls in order, commands highlighted and errors kept", async () => {
    const source = new FakeSource();
    const calls = [
      callOf("c1", "bash", "npm test", { durationMs: 1_200, endedAt: CLOCK + 1_200 }),
      callOf("c2", "read", "src/index.ts"),
      callOf("c3", "bash", "npm run lint", {
        status: "failed",
        endedAt: CLOCK + 300,
        error: "biome: 3 errors",
      }),
    ];
    source.rows = [
      loopView("loop01", {
        name: "review loop",
        fires: 1,
        iterations: [iterationOf(1, calls, { endedAt: CLOCK + 2_000, droppedCalls: 4 })],
      }),
    ];
    const { panel, drawn } = await openOn("loops", source);
    await panel.settle();

    panel.handleInput(ENTER);
    await panel.settle();
    panel.handleInput(ENTER);
    await panel.settle();

    const screen = drawn();
    expect(screen).toContain("fire 1");
    expect(screen.indexOf("npm test")).toBeLessThan(screen.indexOf("src/index.ts"));
    expect(screen.indexOf("src/index.ts")).toBeLessThan(screen.indexOf("npm run lint"));
    expect(screen).toContain("npm test");
    expect(screen).toContain("biome: 3 errors");
    expect(screen).toContain("+4 earlier calls dropped");

    panel.dispose();
  });

  it("walks older iterations with the arrows and returns through the left arrow", async () => {
    const source = new FakeSource();
    source.rows = [
      loopView("loop01", {
        name: "review loop",
        fires: 3,
        iterations: [
          iterationOf(1, [callOf("a", "bash", "command one")]),
          iterationOf(2, [callOf("b", "bash", "command two")]),
          iterationOf(3, [callOf("c", "bash", "command three")]),
        ],
      }),
    ];
    const { panel, drawn } = await openOn("loops", source);
    await panel.settle();

    panel.handleInput(ENTER);
    await panel.settle();
    panel.handleInput(ENTER);
    await panel.settle();
    expect(drawn()).toContain("command three");

    panel.handleInput(LEFT);
    panel.handleInput(DOWN);
    panel.handleInput(ENTER);
    await panel.settle();
    expect(drawn()).toContain("command two");
    expect(drawn()).not.toContain("command three");

    panel.handleInput(LEFT);
    panel.handleInput(DOWN);
    panel.handleInput(ENTER);
    await panel.settle();
    expect(drawn()).toContain("command one");

    panel.handleInput(LEFT);
    panel.handleInput(LEFT);
    await panel.settle();
    expect(drawn()).toContain("Enter logs");

    panel.dispose();
  });

  it("scrolls a long list of calls and reports the visible range", async () => {
    const source = new FakeSource();
    const calls = Array.from({ length: 20 }, (_, index) =>
      callOf(`c${String(index)}`, "bash", `step-${String(index + 1).padStart(2, "0")}`),
    );
    source.rows = [
      loopView("loop01", {
        name: "review loop",
        fires: 1,
        iterations: [iterationOf(1, calls)],
      }),
    ];
    const { panel, drawn } = await openOn("loops", source);
    await panel.settle();

    panel.handleInput(ENTER);
    await panel.settle();
    panel.handleInput(ENTER);
    await panel.settle();

    expect(drawn()).toContain(`calls 1–${String(DETAIL_OUTPUT_LINES)} of 20`);
    expect(drawn()).toContain("step-01");
    expect(drawn()).not.toContain("step-20");

    panel.handleInput(DOWN);
    await panel.settle();
    expect(drawn()).toContain(`calls 2–${String(DETAIL_OUTPUT_LINES + 1)} of 20`);

    panel.handleInput("\u001b[6~");
    await panel.settle();
    expect(drawn()).toContain("calls 9–20 of 20");
    expect(drawn()).toContain("step-20");
    expect(drawn()).not.toContain("step-01");

    panel.dispose();
  });

  it("stops a loop from its detail view with k", async () => {
    const source = new FakeSource();
    source.rows = [loopView("loop01", { name: "review loop" })];
    source.stop = async (id: string): Promise<PanelStopResult | undefined> => {
      source.stopped.push(id);
      return { outcome: "completed", view: loopView(id, { status: "completed" }) };
    };
    const { panel, drawn } = await openOn("loops", source);
    await panel.settle();

    panel.handleInput(ENTER);
    await panel.settle();
    panel.handleInput("k");
    await panel.settle();

    expect(source.stopped).toEqual(["loop01"]);
    expect(drawn()).toContain("stopped loop01 · completed");

    panel.dispose();
  });
});

describe("the list header", () => {
  it("tallies every ending above the rows, whatever the page or filter hides", async () => {
    const source = new FakeSource();
    source.rows = [
      view("run0001", { name: "server", status: "running" }),
      view("done001", { name: "build", status: "completed", exitCode: 0 }),
      view("bad0001", { name: "lint", status: "failed" }),
      view("slow001", { name: "deploy", status: "killed", killReason: "timeout" }),
      view("kill001", { name: "watch", status: "killed", killReason: "user" }),
    ];
    const { panel, drawn } = openPanel(source);
    await panel.settle();

    const header = drawn().split("\n").slice(0, 2).join("\n");
    expect(header).toContain("Background Tasks");
    for (const label of ["Running", "Succeeded", "Failed", "Timeout", "Killed"]) {
      expect(header).toContain(label);
    }

    // The filter narrows the rows, never the tally: with `failed` on, only `lint`
    // is listed and the header still names all five endings (ADR-0012).
    pressFilter(panel, "failed");
    expect(plain(drawn())).toContain("filter: failed");
    expect(drawn()).toContain("lint");
    expect(drawn()).not.toContain("server");

    panel.dispose();
  });
});

describe("the status filter", () => {
  /** One row per ending the filter has to tell apart, plus a paused schedule. */
  function byStatus(): FakeSource {
    const source = new FakeSource();
    source.rows = [
      view("run0001", { name: "server", status: "running" }),
      view("done001", { name: "build", status: "completed", exitCode: 0 }),
      view("bad0001", { name: "lint", status: "failed" }),
      view("slow001", { name: "deploy", status: "killed", killReason: "timeout" }),
      view("kill001", { name: "watch", status: "killed", killReason: "user" }),
      loopView("loop01", { name: "review loop", status: "paused" }),
    ];
    return source;
  }

  it("walks the status filters on f in list order, and names each in the header", async () => {
    const { panel, drawn } = openPanel(byStatus());
    await panel.settle();

    // The panel opens on every status: a session whose work has all ended must
    // not look empty, and `f` narrows to the living rows from here.
    expect(plain(drawn())).toContain(`filter: ${DEFAULT_PANEL_FILTER}`);
    expect(drawn()).toContain("server");
    expect(drawn()).toContain("lint");

    // The walk and the rows it shows are read off the filter list, so a filter
    // added between two others moves this test with it instead of turning red.
    const listed: Partial<Record<PanelFilter, readonly string[]>> = {
      // A killed task finished without failing, so it is done, not failed.
      done: ["build", "deploy", "watch"],
      all: ["server", "build", "lint"],
      failed: ["lint"],
    };
    const start = PANEL_FILTERS.indexOf(DEFAULT_PANEL_FILTER);
    for (const next of [...PANEL_FILTERS.slice(start + 1), ...PANEL_FILTERS.slice(0, start + 1)]) {
      panel.handleInput("f");
      expect(plain(drawn())).toContain(`filter: ${next}`);
      for (const name of listed[next] ?? []) expect(drawn()).toContain(name);
      if (next === "failed") expect(drawn()).not.toContain("server");
    }

    // One press from the opening filter narrows to live rows only, and the walk's
    // last step brings every status back.
    panel.handleInput("f");
    expect(plain(drawn())).toContain("filter: running");
    expect(drawn()).toContain("server");
    expect(drawn()).not.toContain("lint");

    panel.dispose();
  });

  it("narrows a query by the status filter it is paired with", async () => {
    const source = new FakeSource();
    source.rows = [
      view("bg-aaaaa", { name: "deploy east", status: "running" }),
      view("bg-bbbbb", { name: "deploy west", status: "failed", exitCode: 1 }),
    ];
    const { panel, drawn } = openPanel(source);
    await panel.settle();

    panel.handleInput("/");
    for (const character of "dpl") panel.handleInput(character);
    // The panel opens on every status, so both rows answer the query; `f` then
    // decides which of them the list keeps.
    expect(plain(drawn())).toContain("deploy east");
    expect(plain(drawn())).toContain("deploy west");

    // Leaving search keeps the query; the filter narrows what it let through.
    panel.handleInput("\x1bq");
    expect(plain(drawn())).toContain("deploy east");
    expect(plain(drawn())).toContain("deploy west");
    pressFilter(panel, "failed");
    expect(plain(drawn())).toContain("deploy west");
    expect(plain(drawn())).not.toContain("deploy east");

    panel.dispose();
  });

  it("counts a paused schedule as running, since it is still owed a turn", async () => {
    const { panel, drawn } = await openOn("loops", byStatus());

    pressFilter(panel, "running");
    expect(drawn()).toContain("review loop");
    expect(drawn()).toContain("filter: running");
    expect(drawn()).not.toContain("Nothing");

    panel.dispose();
  });

  it("keeps the filter inside the page it was set on", async () => {
    const { panel, drawn } = await openOn("loops", byStatus());
    expect(drawn()).toContain("review loop");

    pressFilter(panel, "done");
    // Done: the paused loop is not done, so the page empties.
    expect(drawn()).toContain("Nothing here matches this status");

    // Processes are untouched by a filter set on the loops page.
    panel.handleInput("1");
    expect(drawn()).toContain("filter: done");
    expect(drawn()).toContain("build");
    expect(drawn()).not.toContain("server");

    panel.dispose();
  });

  it("keeps a chain under running while its steps run, and under done once they end", async () => {
    const source = new FakeSource();
    source.rows = [
      chainView("ch-run01", { name: "ship it" }),
      chainView("ch-done1", { name: "old news", status: "completed" }),
    ];
    const { panel, drawn } = await openOn("chains", source);
    pressFilter(panel, "running");
    expect(drawn()).toContain("ship it");
    expect(drawn()).not.toContain("old news");

    // Done: the finished queue is the only one left on the page.
    pressFilter(panel, "done");
    expect(drawn()).toContain("old news");
    expect(drawn()).not.toContain("ship it");

    panel.dispose();
  });
  it("shows a raised signal under its own filter and keeps the running queue", async () => {
    const source = new FakeSource();
    source.rows = [
      cmdLoopView("lc-raised", { name: "issue watch", signalRaised: true }),
      cmdLoopView("lc-quiet1", { name: "nightly probe" }),
    ];
    const { panel, drawn } = await openOn("loops", source);

    // Both loops are live, so running lists both; the raised one says why it
    // last woke the agent (ADR-0018).
    expect(drawn()).toContain("issue watch");
    expect(drawn()).toContain("⚑ signal");

    pressFilter(panel, "signal");
    expect(plain(drawn())).toContain("filter: signal");
    expect(drawn()).toContain("issue watch");
    expect(drawn()).not.toContain("nightly probe");

    panel.dispose();
  });
});
describe("rerun and the output path", () => {
  it("reruns the selected task with R and selects the new row", async () => {
    const source = new FakeSource();
    source.rows = [view("run0001", { name: "server" })];
    const { panel, drawn } = openPanel(source);
    await panel.settle();

    panel.handleInput("R");
    await panel.settle();

    expect(source.reran).toEqual(["run0001"]);
    expect(drawn()).toContain("ran run0001 again as run00012");

    panel.dispose();
  });

  it("refuses to rerun a loop row", async () => {
    const source = new FakeSource();
    source.rows = [loopView("loop01", { name: "review loop" })];
    const { panel, drawn } = await openOn("loops", source);

    panel.handleInput("R");
    await panel.settle();

    expect(source.reran).toEqual([]);
    expect(drawn()).toContain("A loop is scheduled, not run");

    panel.dispose();
  });

  it("shows the output path with c", async () => {
    const source = new FakeSource();
    source.rows = [view("run0001", { name: "server" })];
    const { panel, drawn } = openPanel(source);
    await panel.settle();

    panel.handleInput("c");
    await panel.settle();

    expect(drawn()).toContain("output: /work/.pi/tasks/session/run0001.output");

    panel.dispose();
  });

  /**
   * A command loop with one finished fire, plus the child record that fire started.
   * The child is listed separately, as the store lists it: a detail page resolves it
   * by id and no page of the list ever shows it (ADR-0014).
   */
  function loopWithFire(): FakeSource {
    const source = new FakeSource();
    source.rows = [
      cmdLoopView(
        "lc00001",
        { name: "watch loop", fires: 45, fireHistory: [fireOf(44), fireOf(45)] },
        30_000,
        5_000,
      ),
      view("bg-00045", {
        name: "watch loop #45",
        parentId: "lc00001",
        fire: 45,
        createdAt: CLOCK,
      }),
    ];
    return source;
  }

  /** Walk to a fire's own detail page: the list, the loop, then the newest fire. */
  async function openFireDetail(source: FakeSource): Promise<Opened> {
    const opened = await openOn("loops", source);
    await opened.panel.settle();
    opened.panel.handleInput(ENTER);
    await opened.panel.settle();
    opened.panel.handleInput(ENTER);
    await opened.panel.settle();
    return opened;
  }

  it("reruns the fire whose detail page is open, not the loop around it", async () => {
    const source = loopWithFire();
    const { panel, drawn } = await openFireDetail(source);

    panel.handleInput("R");
    await panel.settle();

    // The page belongs to the fire, so the key does too.
    expect(source.reran).toEqual(["bg-00045"]);
    expect(drawn()).toContain("ran bg-00045 again as bg-000452");
    expect(drawn()).not.toContain("A loop is scheduled, not run");

    panel.dispose();
  });

  it("prints the open fire's own output path with c", async () => {
    const source = loopWithFire();
    const { panel, drawn } = await openFireDetail(source);

    panel.handleInput("c");
    await panel.settle();

    expect(drawn()).toContain("output: /work/.pi/tasks/session/bg-00045.output");
    expect(drawn()).not.toContain("a loop writes no output file");

    panel.dispose();
  });
});

describe("recency and search", () => {
  const ALT_Q = "\x1bq";
  const BACKSPACE = "\x7f";

  /** Three tasks whose commands, ids and statuses each say something different. */
  function searchFixture(): FakeSource {
    const source = new FakeSource();
    source.rows = [
      view("bg-a1b2c", { name: "web build", command: "npm run build", createdAt: 1_000 }),
      view("bg-b2c3d", { name: "unit tests", command: "npm test", createdAt: 2_000 }),
      view(
        "bg-c3d4e",
        {
          name: "lint run",
          command: "npm run lint",
          status: "failed",
          createdAt: 3_000,
          endedAt: 4_000,
          exitCode: 1,
        },
        1_000,
      ),
    ];
    return source;
  }

  it("orders rows by the last change, not by when they were created", async () => {
    const source = new FakeSource();
    source.rows = [
      // Created first, changed last: recency, not age, decides the order.
      view("bg-aaaaa", { name: "old build", createdAt: 2_000, updatedAt: 9_000 }),
      view("bg-bbbbb", { name: "new task", createdAt: 8_000, updatedAt: 8_500 }),
    ];
    const { panel, drawn } = openPanel(source);
    await panel.settle();

    const lines = drawn().split("\n");
    const changed = lines.findIndex((line) => line.includes("old build"));
    const created = lines.findIndex((line) => line.includes("new task"));
    expect(changed).toBeGreaterThan(-1);
    expect(created).toBeGreaterThan(changed);

    panel.dispose();
  });

  it("shows how long ago a task last changed, on its row and in the detail", async () => {
    const source = new FakeSource();
    source.rows = [view("bg-aaaaa", { name: "nightly build", updatedAt: 5_000 }, 2_000, 512)];
    const clock = 17_000; // Twelve seconds after the last change.
    const { panel, drawn } = openPanel(source, () => clock);
    await panel.settle();

    const row = drawn()
      .split("\n")
      .find((line) => line.includes("nightly build"));
    expect(row).toContain("12s ago");

    panel.handleInput(ENTER);
    // The label column pads the value, so the absolute time and its age are
    // asserted as the two things the field says.
    expect(plain(drawn())).toContain("Updated:");
    expect(plain(drawn())).toContain(formatClockTime(5_000));
    expect(plain(drawn())).toContain("12s ago");

    panel.dispose();
  });

  it("filters the page by a command substring as the query is typed", async () => {
    const source = searchFixture();
    const { theme, painted } = recordingTheme();
    const { panel, drawn } = openPanel(source, () => 13_000, theme);
    await panel.settle();

    panel.handleInput("/");
    for (const character of "build") panel.handleInput(character);

    expect(plain(drawn())).toContain("search: build");
    expect(drawn()).toContain("web build");
    expect(drawn()).not.toContain("unit tests");
    // The counts still cover every task: the failed lint run is out of the query,
    // not out of the tally.
    expect(painted.some(({ colour }) => colour === "error")).toBe(true);

    panel.dispose();
  });

  it("matches a query as an in-order subsequence, not as a substring", async () => {
    const source = new FakeSource();
    source.rows = [
      view("bg-aaaaa", { name: "deploy-bg", createdAt: 1_000 }),
      view("bg-bbbbb", { name: "build-test", createdAt: 2_000 }),
      view("bg-ccccc", { name: "unit tests", createdAt: 3_000 }),
    ];
    const { panel, drawn } = openPanel(source, () => 13_000, plainTheme());
    await panel.settle();

    panel.handleInput("/");
    for (const character of "dbg") panel.handleInput(character);

    // `dbg` sits inside `deploy-bg` one letter at a time; no field of the other
    // two rows carries the three letters in order.
    expect(drawn()).toContain("deploy-bg");
    expect(drawn()).not.toContain("build-test");
    expect(drawn()).not.toContain("unit tests");

    for (let index = 0; index < 3; index += 1) panel.handleInput(BACKSPACE);
    for (const character of "bldt") panel.handleInput(character);

    // Neither `bldt` nor `bt` is a substring of `build-test`.
    expect(drawn()).toContain("build-test");
    expect(drawn()).not.toContain("deploy-bg");

    panel.dispose();
  });

  it("ranks a tight match above a scattered one, whatever the recency", async () => {
    const source = new FakeSource();
    source.rows = [
      // The scattered match is the newer row, so recency alone would keep it on top.
      view("bg-aaaaa", { name: "debug", updatedAt: 9_000 }),
      view("bg-bbbbb", { name: "deploy-bg", updatedAt: 1_000 }),
    ];
    const { panel, drawn } = openPanel(source, () => 13_000, plainTheme());
    await panel.settle();
    const rowLine = (id: string): number =>
      drawn()
        .split("\n")
        .findIndex((line) => line.includes(id));
    expect(rowLine("bg-aaaaa")).toBeLessThan(rowLine("bg-bbbbb"));

    panel.handleInput("/");
    for (const character of "dbg") panel.handleInput(character);

    // `bg` sits together in `deploy-bg` and `b` starts a word; `debug` has all
    // three letters, but scattered through the name.
    expect(rowLine("bg-bbbbb")).toBeLessThan(rowLine("bg-aaaaa"));

    panel.dispose();
  });

  it("prefers the shorter field when two matches are as tight", async () => {
    const source = new FakeSource();
    source.rows = [
      view("bg-aaaaa", { name: "build-logs-archive", updatedAt: 9_000 }),
      view("bg-bbbbb", { name: "build", updatedAt: 1_000 }),
    ];
    const { panel, drawn } = openPanel(source, () => 13_000, plainTheme());
    await panel.settle();
    const rowLine = (id: string): number =>
      drawn()
        .split("\n")
        .findIndex((line) => line.includes(id));

    panel.handleInput("/");
    for (const character of "build") panel.handleInput(character);

    expect(rowLine("bg-bbbbb")).toBeLessThan(rowLine("bg-aaaaa"));

    panel.dispose();
  });

  it("lights the characters it matched, and only those, inside the row", async () => {
    const source = new FakeSource();
    source.rows = [view("bg-aaaaa", { name: "deploy-bg" })];
    const { theme, painted } = recordingTheme();
    const { panel, drawn } = openPanel(source, () => 13_000, theme);
    await panel.settle();

    panel.handleInput("/");
    for (const character of "dbg") panel.handleInput(character);

    const row = drawn()
      .split("\n")
      .find((line) => line.includes("bg-aaaaa"));
    expect(row).toBeDefined();
    expect(painted).toContainEqual({ colour: "accent", text: "d" });
    expect(painted).toContainEqual({ colour: "accent", text: "bg" });
    // The characters between matches keep the name's own colour.
    expect(painted).toContainEqual({ colour: "text", text: "eploy-" });
    expect(row).toContain("deploy-bg");

    panel.dispose();
  });

  it("finds a row by its id", async () => {
    const source = searchFixture();
    const { panel, drawn } = openPanel(source);
    await panel.settle();
    // The panel opens on every status, so the fixture's failed row is already listed.

    panel.handleInput("/");
    for (const character of "a1b") panel.handleInput(character);

    // Every id starts `bg-`, so a fuzzy query has to name the part that differs.
    expect(drawn()).toContain("web build");
    expect(drawn()).not.toContain("unit tests");
    expect(drawn()).not.toContain("lint run");

    panel.dispose();
  });

  it("never turns a fire into a row, however well the query fits it", async () => {
    const source = new FakeSource();
    source.rows = [
      view("bg-aaaaa", {
        name: "build",
        status: "completed",
        exitCode: 0,
        command: "npm run build",
      }),
      // The failing fire of some command loop: a record, not a row (ADR-0014).
      view("bg-bbbbb", {
        name: "watch loop #1",
        parentId: "lc00001",
        fire: 1,
        command: "deploy deploy",
        status: "completed",
        exitCode: 0,
      }),
    ];
    const { panel, drawn } = openPanel(source);
    await panel.settle();

    panel.handleInput("/");
    for (const character of "deploy") panel.handleInput(character);

    expect(drawn()).toContain("Nothing on this page matches the search");

    panel.dispose();
  });

  it("says so when the hit came from a command the row never prints", async () => {
    const source = new FakeSource();
    source.rows = [view("bg-aaaaa", { name: "build", command: "make deploy" })];
    const { panel, drawn } = openPanel(source);
    await panel.settle();

    panel.handleInput("/");
    for (const character of "deploy") panel.handleInput(character);

    const row = drawn()
      .split("\n")
      .find((line) => line.includes("bg-aaaaa"));
    expect(row).toBeDefined();
    expect(plain(row ?? "")).toContain("via command");
    // The note is the row's own admission; there is nothing on the row to light.
    expect(row).not.toContain("<bold><accent>deploy</accent></bold>");

    panel.dispose();
  });

  it("says so when the hit came from a loop's prompt", async () => {
    const source = new FakeSource();
    source.rows = [loopView("lc00001", { name: "nightly", prompt: "review the diff" })];
    const { panel, drawn } = await openOn("loops", source);
    await panel.settle();

    panel.handleInput("/");
    for (const character of "diff") panel.handleInput(character);

    const row = drawn()
      .split("\n")
      .find((line) => line.includes("lc00001"));
    expect(row).toBeDefined();
    expect(plain(row ?? "")).toContain("via prompt");

    panel.dispose();
  });

  it("says so when a chain's own name is the only word the query hit", async () => {
    const source = new FakeSource();
    source.rows = [
      chainView("ch-abcde", { name: "nightly", steps: ["bg-00001"], cursor: 0 }),
      view("bg-00001", { name: "deploy", parentId: "ch-abcde" }),
    ];
    const { panel, drawn } = await openOn("chains", source);
    await panel.settle();

    panel.handleInput("/");
    for (const character of "night") panel.handleInput(character);

    const row = drawn()
      .split("\n")
      .find((line) => line.includes("ch-abcde"));
    expect(row).toBeDefined();
    // The row spends its name column on the queue, so `nightly` is not on it.
    expect(plain(row ?? "")).toContain("deploy");
    expect(plain(row ?? "")).toContain("via name");

    panel.dispose();
  });

  it("filters by the kind word the row shows, so an prompt loop answers to llm", async () => {
    const source = new FakeSource();
    source.rows = [
      loopView("lp-abcde", { name: "nightly review", createdAt: 2_000 }),
      cmdLoopView("lc-abcde", { name: "nightly probe", createdAt: 1_000 }),
    ];
    const { panel, drawn } = await openOn("loops", source);

    panel.handleInput("/");
    for (const character of "llm") panel.handleInput(character);

    expect(drawn()).toContain("nightly review");
    expect(drawn()).not.toContain("nightly probe");
  });

  it("finds a row by the status word it draws, and by no word it does not", async () => {
    const source = searchFixture();
    const { panel, drawn } = openPanel(source);
    await panel.settle();
    // The panel opens on every status, so the fixture's failed row is already listed.
    panel.handleInput("/");
    for (const character of "failed") panel.handleInput(character);

    // The status word is printed in the row's status column, so it is a fair
    // thing to type; nothing reaches a row by a word the row never shows.
    expect(plain(drawn())).toContain("search: failed");
    expect(drawn()).toContain("lint run");
    expect(drawn()).not.toContain("web build");
  });

  it("turns a pasted command into a one-line query", async () => {
    const source = searchFixture();
    const { panel, drawn } = openPanel(source);
    await panel.settle();

    panel.handleInput("/");
    panel.handleInput("\x1b[200~npm test\nnpm run lint\x1b[201~");

    expect(plain(drawn())).toContain("search: npm test npm run lint");
    expect(plain(drawn())).not.toContain("search: npm test\n");

    panel.dispose();
  });

  it("edits the query with backspace", async () => {
    const source = searchFixture();
    const { panel, drawn } = openPanel(source);
    await panel.settle();

    panel.handleInput("/");
    for (const character of "build") panel.handleInput(character);
    panel.handleInput(BACKSPACE);

    expect(plain(drawn())).toContain("search: buil");
    expect(drawn()).toContain("web build");

    panel.dispose();
  });

  it("leaves search on alt+q with the query kept, and closes on the second alt+q", async () => {
    const source = searchFixture();
    const { panel, done, drawn } = openPanel(source);
    await panel.settle();

    panel.handleInput("/");
    for (const character of "build") panel.handleInput(character);

    panel.handleInput(ALT_Q);
    expect(done).not.toHaveBeenCalled();
    // The header keeps saying why rows are missing after search mode is left.
    expect(plain(drawn())).toContain("search: build");
    expect(drawn()).toContain("web build");

    panel.handleInput(ALT_Q);
    expect(done).toHaveBeenCalledTimes(1);

    panel.dispose();
  });

  it("closes nothing on escape or q", async () => {
    const source = searchFixture();
    const { panel, done } = openPanel(source);
    await panel.settle();

    panel.handleInput("\x1b");
    panel.handleInput("q");
    expect(done).not.toHaveBeenCalled();

    panel.handleInput("/");
    panel.handleInput("build");
    panel.handleInput("\x1b");
    expect(done).not.toHaveBeenCalled();

    panel.dispose();
  });
});

describe("command loops in the list and in the detail", () => {
  it("puts the newest three fires on the row, oldest left, and never shows a fire as a row", async () => {
    const source = new FakeSource();
    source.rows = [
      cmdLoopView(
        "lc00001",
        {
          name: "watch loop",
          command: "node watch.js",
          fires: 45,
          fireHistory: [
            fireOf(42),
            fireOf(43),
            fireOf(44, { outcome: "failed", exitCode: 2 }),
            fireOf(45, {
              outcome: "running",
              exitCode: undefined,
              durationMs: undefined,
              outputBytes: undefined,
              endedAt: undefined,
            }),
          ],
        },
        30_000,
        5_000,
      ),
      // The fire's own process task is a record, not a row (ADR-0014).
      view("bg-00001", { name: "watch loop #1", parentId: "lc00001", fire: 1 }),
    ];
    // A recording theme keeps every glyph in place and still says what colour the
    // panel asked for, so the strip can be checked for both order and outcome.
    const { theme, painted } = recordingTheme();
    const { panel, drawn } = await openOn("loops", source, () => 13_000, theme);
    await panel.settle();

    // A wide page fits all three cells; how the strip gives way is the next test.
    const row = panel
      .render(160)
      .join("\n")
      .split("\n")
      .find((line) => line.includes("watch loop"));
    if (row === undefined) throw new Error("the loop row must render");
    expect(row).not.toContain("#42");
    expect(row).toContain("45 fires");
    expect(row).toContain("#43✓ #44✗ #45•");
    expect(row.indexOf("#43")).toBeLessThan(row.indexOf("#44"));
    expect(row.indexOf("#44")).toBeLessThan(row.indexOf("#45"));
    // Each cell is coloured by its own outcome: success, failure, still running.
    expect(painted).toContainEqual({ colour: "success", text: "#43✓" });
    expect(painted).toContainEqual({ colour: "error", text: "#44✗" });
    expect(painted).toContainEqual({ colour: "accent", text: "#45•" });
    // The child shows only in the loop's own detail, never as a list row.
    expect(drawn()).not.toContain("watch loop #1");

    panel.dispose();
  });

  it("drops the oldest strip cells on a narrow row and omits the strip when nothing fits", async () => {
    const source = new FakeSource();
    source.rows = [
      cmdLoopView(
        "lc00001",
        {
          name: "watch loop",
          fires: 45,
          fireHistory: [
            fireOf(43),
            fireOf(44, { outcome: "failed", exitCode: 2 }),
            fireOf(45, { outcome: "skipped", exitCode: undefined }),
          ],
        },
        30_000,
        5_000,
      ),
    ];
    const { panel } = await openOn("loops", source, () => 13_000, plainTheme());
    await panel.settle();

    const widths = [160, 140, 120, 100, 90, 80, 70, 60, 50, 44, 38];
    const rows = widths.map((width) => {
      const line = panel
        .render(width)
        .join("\n")
        .split("\n")
        .find((candidate) => candidate.includes("watch loop"));
      if (line === undefined) throw new Error(`the row must render at width ${String(width)}`);
      return line;
    });
    const cells = ["#43✓", "#44✗", "#45–"];

    // The widest row carries all three cells, oldest left.
    expect(rows[0]).toContain(cells.join(" "));
    // Narrowing only ever drops cells, and always from the left: a row that shows
    // an older cell shows every newer one too (ADR-0015).
    const counts = rows.map((row) => cells.filter((cell) => row.includes(cell)).length);
    for (const [index, count] of counts.entries()) {
      if (index > 0) expect(count).toBeLessThanOrEqual(counts[index - 1] ?? 3);
      if (row_shows(rows[index] ?? "", cells[0] ?? "")) {
        expect(rows[index]).toContain(cells[1] ?? "");
        expect(rows[index]).toContain(cells[2] ?? "");
      }
      if (row_shows(rows[index] ?? "", cells[1] ?? "")) expect(rows[index]).toContain(cells[2]);
    }
    // Too narrow for even one cell: the strip is gone, the row is intact.
    const omitted = rows.find((row) => !row.includes("#45"));
    if (omitted === undefined) throw new Error("some width must omit the strip");
    expect(omitted).toContain("watch loop");
    expect(omitted).toContain("45 fires");

    panel.dispose();
  });

  it("shows a command loop's failure streak and its backoff, and keeps the schedule as written", async () => {
    const source = new FakeSource();
    source.rows = [
      cmdLoopView(
        "lc00001",
        {
          name: "watch loop",
          schedule: "10s",
          nextFireAt: CLOCK + 40 * 60_000,
          fires: 5,
          consecutiveFailures: 3,
          missedFires: 1,
          fireHistory: [
            fireOf(4, { outcome: "failed", exitCode: 1 }),
            fireOf(5, { outcome: "skipped", exitCode: undefined }),
          ],
        },
        30_000,
        40 * 60_000,
      ),
    ];
    const { panel, drawn } = await openOn("loops", source, () => 13_000, plainTheme());
    await panel.settle();

    const rowAt = (width: number): string => {
      const line = panel.render(width).find((candidate) => candidate.includes("watch loop"));
      if (line === undefined) throw new Error("the loop row must render");
      return line;
    };
    // A hundred columns is tight: the streak and the wait fit and the strip keeps its
    // cells, so the label saying the wait is a backoff is the first thing to go.
    const row = rowAt(WIDTH);
    expect(row).toContain("3 failed");
    expect(row).toContain(`next ${formatDuration(40 * 60_000)}`);
    expect(row).toContain("#4✗");
    expect(row).toContain("#5–");
    // Whatever it sheds, the row stays inside the frame instead of pushing it wide.
    for (const line of panel.render(WIDTH)) {
      expect(visibleWidth(line)).toBeLessThanOrEqual(WIDTH);
    }
    // A wider screen has room for the word, and the wait is then labelled as what it
    // is: the schedule pushed out by the streak, not the schedule as written.
    expect(rowAt(120)).toContain(`next ${formatDuration(40 * 60_000)} (backoff)`);
    // The raw expression is not rewritten into the delay: the row never shows it,
    // and the detail still prints the schedule the user typed.
    expect(row).not.toContain("10s");

    panel.handleInput(ENTER);
    await panel.settle();
    const screen = plain(drawn());
    expect(screen).toContain("Schedule:");
    expect(screen).toContain("10s");
    expect(screen).toContain("Failures:");
    expect(screen).toContain("3 in a row");
    // The skipped fire is counted where the fires are counted, not only as a glyph.
    expect(screen).toContain("1 skipped");
    expect(screen).toContain("backoff");
    panel.dispose();

    // A healthy loop says nothing about failures.
    const healthySource = new FakeSource();
    healthySource.rows = [
      cmdLoopView("lc00002", { name: "healthy loop", fires: 2 }, 30_000, 10_000),
    ];
    const healthyPanel = await openOn("loops", healthySource, () => 13_000, plainTheme());
    await healthyPanel.panel.settle();
    const healthy = healthyPanel
      .drawn()
      .split("\n")
      .find((line) => line.includes("healthy loop"));
    if (healthy === undefined) throw new Error("the healthy row must render");
    expect(healthy).toContain(`next ${formatDuration(10_000)}`);
    expect(healthy).not.toContain("failed");
    expect(healthy).not.toContain("backoff");
    healthyPanel.panel.dispose();
  });

  it("lists fires newest first with time, outcome, exit code, duration and bytes", async () => {
    const source = new FakeSource();
    source.rows = [
      cmdLoopView(
        "lc00001",
        {
          name: "watch loop",
          fires: 46,
          lastFireAt: CLOCK + 450_000,
          nextFireAt: CLOCK + 460_000,
          lastExitCode: 0,
          lastOutputPath: "/state/bg-00046.output",
          lastOutputBytes: 120,
          fireHistory: [
            fireOf(44),
            fireOf(45, { outcome: "failed", exitCode: 2 }),
            fireOf(46, {
              outcome: "skipped",
              exitCode: undefined,
              durationMs: undefined,
              outputBytes: undefined,
            }),
          ],
        },
        30_000,
        5_000,
      ),
    ];
    const { panel, drawn } = await openOn("loops", source);
    await panel.settle();

    panel.handleInput(ENTER);
    await panel.settle();

    const screen = drawn();
    expect(screen).toContain("cmd-loop");
    expect(screen).toContain("node watch.js");
    expect(screen).toContain("fires · newest first · 3 kept · 43 older dropped");
    expect(screen).toContain(formatClockTime(CLOCK + 460_000));
    expect(screen).toContain("exit 0");
    expect(screen).toContain("0.8s");
    expect(screen).toContain("120 B");
    expect(screen).toContain("skipped");
    expect(screen.indexOf("#46")).toBeLessThan(screen.indexOf("#45"));
    expect(screen.indexOf("#45")).toBeLessThan(screen.indexOf("#44"));
    // A skipped fire never ran, so it prints no exit code.
    expect(screen).toContain("#46 · ");

    panel.dispose();
  });

  it("reads the record's own last exit, and never runs a label into its value", async () => {
    const failed = new FakeSource();
    failed.rows = [
      cmdLoopView(
        "lc00001",
        { name: "watch loop", lastExitCode: 22, wakeOnFailure: false },
        30_000,
        5_000,
      ),
    ];
    const first = await openOn("loops", failed);
    await first.panel.settle();
    first.panel.handleInput(ENTER);
    await first.panel.settle();

    const screen = plain(first.drawn());
    expect(screen).toMatch(/Last exit:\s+22/u);
    // `pad` clips silently, so `Wake on failure:` used to print as `Wake on failon`.
    expect(screen).toMatch(/Wake:\s{2,}off/u);
    expect(screen).not.toContain("failon");
    first.panel.dispose();

    // A killed fire leaves the record with `null`, which is "nothing to show", not
    // the word `null` on the page.
    const killed = new FakeSource();
    killed.rows = [
      cmdLoopView("lc00002", { name: "watch loop", lastExitCode: null }, 30_000, 5_000),
    ];
    const second = await openOn("loops", killed);
    await second.panel.settle();
    second.panel.handleInput(ENTER);
    await second.panel.settle();

    const nullScreen = plain(second.drawn());
    expect(nullScreen).toMatch(/Last exit:\s+—/u);
    expect(nullScreen).not.toContain("null");
    second.panel.dispose();
  });

  it("opens a fire's output, returns to the loop with the left arrow, and stops only that fire", async () => {
    const source = new FakeSource();
    const child: PanelTaskView = view("bg-00045", {
      name: "watch loop #45",
      parentId: "lc00001",
      fire: 45,
      createdAt: CLOCK,
    });
    source.rows = [
      cmdLoopView(
        "lc00001",
        {
          name: "watch loop",
          fires: 45,
          fireHistory: [fireOf(44), fireOf(45, { taskId: "bg-00045" })],
        },
        30_000,
        5_000,
      ),
      child,
    ];
    source.tails.set("bg-00045", { text: "hello from fire 45", lines: 1, truncated: false });
    const { panel, drawn } = await openOn("loops", source);
    await panel.settle();

    panel.handleInput(ENTER);
    await panel.settle();
    // The newest fire sits under the cursor, so one more enter opens its child.
    panel.handleInput(ENTER);
    await panel.settle();

    expect(source.tailed).toEqual(["bg-00045"]);
    expect(plain(drawn())).toContain("hello from fire 45");

    panel.handleInput(LEFT);
    await panel.settle();
    expect(plain(drawn())).toContain("fires · newest first");

    panel.handleInput(ENTER);
    await panel.settle();
    panel.handleInput("k");
    await panel.settle();
    // `k` in a fire detail stops that fire, not the schedule around it.
    expect(source.stopped).toEqual(["bg-00045"]);

    panel.dispose();
  });

  it("finds a command loop by its command and by its kind word", async () => {
    const byCommand = new FakeSource();
    byCommand.rows = [
      cmdLoopView("lc00001", { name: "nightly probe", command: "node probe.js" }),
      cmdLoopView("lc00002", { name: "nightly review" }),
    ];
    const first = await openOn("loops", byCommand);
    await first.panel.settle();

    first.panel.handleInput("/");
    for (const character of "probe.js") first.panel.handleInput(character);
    await first.panel.settle();
    expect(first.drawn()).toContain("nightly probe");
    expect(first.drawn()).not.toContain("nightly review");
    first.panel.dispose();

    const byKind = new FakeSource();
    byKind.rows = [
      cmdLoopView("lc00001", { name: "nightly probe", command: "node probe.js" }),
      cmdLoopView("lc00002", { name: "nightly review" }),
    ];
    const second = await openOn("loops", byKind);
    await second.panel.settle();

    second.panel.handleInput("/");
    for (const character of "cmd") second.panel.handleInput(character);
    await second.panel.settle();
    expect(second.drawn()).toContain("nightly probe");
    expect(second.drawn()).toContain("nightly review");
    second.panel.dispose();
  });
});

describe("chains in the list and in the detail", () => {
  const CHAIN = "ch-abcde";

  /**
   * One chain of three steps as the store keeps them: the steps are ordinary process
   * records with a `parentId`, so the panel resolves them by id and never lists them
   * as rows of their own (ADR-0014).
   */
  function chainOf(names: readonly string[] = ["build", "deploy", "smoke"]): PanelTaskView[] {
    const ids = names.map((_, index) => `bg-0000${String(index + 1)}`);
    const steps = names.map((name, index) =>
      view(
        ids[index] ?? "bg-00000",
        {
          name,
          parentId: CHAIN,
          status: index === 0 ? "completed" : index === 1 ? "running" : "waiting",
          createdAt: 1_000 + index * 2_000,
          updatedAt: 3_000 + index * 2_000,
          ...(index === 0 ? { exitCode: 0, endedAt: 3_000 } : {}),
        },
        3_000,
      ),
    );
    return [
      chainView(
        CHAIN,
        { name: "build", steps: ids, cursor: 1, createdAt: 1_000, updatedAt: 5_000 },
        12_000,
      ),
      ...steps,
    ];
  }

  it("draws a chain as one row of steps, the running one in the accent colour", async () => {
    const source = new FakeSource();
    source.rows = chainOf();
    const { theme, painted } = recordingTheme();
    const { panel, drawn } = await openOn("chains", source, () => 13_000, theme);
    await panel.settle();

    const lines = panel
      .render(WIDTH)
      .join("\n")
      .split("\n")
      .filter((line) => line.includes("build → deploy → smoke"));
    expect(lines).toHaveLength(1);
    // The chain is one row: its steps never get rows of their own.
    expect(drawn()).not.toContain("bg-00002");
    expect(drawn()).not.toContain("1/3");
    expect(drawn()).toContain("2/3");
    // The step being worked on is the one the page points at.
    expect(painted).toContainEqual({ colour: "accent", text: "deploy" });
    expect(painted).toContainEqual({ colour: "success", text: "build" });
    expect(painted).toContainEqual({ colour: "muted", text: "smoke" });

    panel.dispose();
  });

  it("sheds the finished steps on a narrow row and keeps the running one", async () => {
    const source = new FakeSource();
    source.rows = chainOf(["compile assets", "deploy edge", "smoke test"]);
    const { panel } = await openOn("chains", source, () => 13_000, plainTheme());
    await panel.settle();

    const narrow = panel.render(70).join("\n");
    expect(narrow).toContain("deploy edge");
    expect(narrow).not.toContain("compile assets");
    expect(narrow).toContain("…");
    // Nothing wraps: every line still fits the width it was given.
    for (const line of panel.render(70)) expect(visibleWidth(line)).toBeLessThanOrEqual(70);

    panel.dispose();
  });

  it("opens the chain detail on its steps, in run order, with what each ended with", async () => {
    const source = new FakeSource();
    source.rows = chainOf();
    const { panel, drawn } = await openOn("chains", source, () => 13_000, plainTheme());
    await panel.settle();

    panel.handleInput(ENTER);
    await panel.settle();

    const text = drawn();
    expect(text).toContain("chain: build");
    expect(text).toContain("1 of 3 done · step 2 of 3");
    const build = text.indexOf("1. build");
    const deploy = text.indexOf("2. deploy");
    const smoke = text.indexOf("3. smoke");
    expect(build).toBeGreaterThan(-1);
    expect(build).toBeLessThan(deploy);
    expect(deploy).toBeLessThan(smoke);
    // Every line leads with its status and its name, and the numbers trail: a
    // narrow pane then keeps what the step is instead of what it took.
    expect(text).toMatch(/completed\s+1\. build · exit 0 · 2\.0s/);
    expect(text).toMatch(/running\s+2\. deploy · 10\.0s\b/);
    // A step that has not run yet has no duration and no exit code to report.
    expect(text).toMatch(/waiting\s+3\. smoke · —/);

    panel.dispose();
  });

  it("stops the whole chain from the running step on k, never a step of its own", async () => {
    const source = new FakeSource();
    source.rows = chainOf();
    const { panel, source: fake, drawn } = await openOn("chains", source);
    await panel.settle();

    panel.handleInput("k");
    await panel.settle();

    expect(fake.stopped).toEqual([CHAIN]);
    expect(drawn()).toContain(`stopped ${CHAIN}`);
    expect(fake.stopped).not.toContain("bg-00002");

    panel.dispose();
  });

  it("refuses to rerun a chain and to name an output file it does not have", async () => {
    const source = new FakeSource();
    source.rows = chainOf();
    const { panel, drawn } = await openOn("chains", source);
    await panel.settle();

    panel.handleInput("R");
    await panel.settle();
    expect(drawn()).toContain("A chain is a queue; run its steps again with pretty_task_bg_run.");
    expect(source.reran).toEqual([]);

    panel.handleInput("c");
    await panel.settle();
    expect(drawn()).toContain("a chain writes no output of its own");

    panel.dispose();
  });

  it("finds a chain by a step name its row shows, and by no word it leaves out", async () => {
    const source = new FakeSource();
    source.rows = chainOf().map((row) =>
      row.task.kind === "process" && row.task.name === "deploy"
        ? { ...row, task: { ...row.task, command: "curl -sf https://edge" } }
        : row,
    );
    const { panel, drawn } = await openOn("chains", source, () => 13_000, plainTheme());
    await panel.settle();

    panel.handleInput("/");
    for (const character of "deploy") panel.handleInput(character);
    await panel.settle();
    expect(drawn()).toContain("build → deploy → smoke");

    // A step's command is not on the row, so it must not bring the row back.
    for (let index = 0; index < "deploy".length; index += 1) panel.handleInput("\u007f");
    for (const character of "curl") panel.handleInput(character);
    await panel.settle();
    expect(drawn()).toContain("Nothing on this page matches the search");
    expect(drawn()).not.toContain("build → deploy → smoke");

    panel.dispose();
  });

  it("lights the matched step inside a chain's column", async () => {
    const source = new FakeSource();
    source.rows = chainOf();
    const { theme, painted } = recordingTheme();
    const { panel, drawn } = await openOn("chains", source, () => 13_000, theme);
    await panel.settle();

    panel.handleInput("/");
    for (const character of "smo") panel.handleInput(character);

    const row = drawn()
      .split("\n")
      .find((line) => line.includes("ch-abcde"));
    expect(row).toBeDefined();
    // `smoke` is a waiting step, so its own colour is muted; only the query's
    // characters take the accent.
    expect(painted).toContainEqual({ colour: "accent", text: "smo" });
    expect(painted).toContainEqual({ colour: "muted", text: "ke" });
    expect(row).toContain("build → deploy → smoke");

    panel.dispose();
  });

  it("counts a fire the pages never give a row, as ADR 0014 asks", async () => {
    const source = new FakeSource();
    source.rows = [
      view("bg-aaaaa", { name: "server", status: "running" }),
      view("bg-bbbbb", { name: "unit tests", status: "completed", exitCode: 0 }),
      // The failing fire of some command loop: a record, not a row.
      view("bg-ccccc", {
        name: "watch loop #7",
        parentId: "lc00001",
        fire: 7,
        status: "failed",
        exitCode: 1,
      }),
    ];
    const { panel, drawn } = await openOn("processes", source, () => 13_000, plainTheme());
    await panel.settle();

    expect(drawn()).toContain("Failed 1");
    expect(drawn()).toContain("Running 1");
    expect(drawn()).not.toContain("watch loop #7");

    panel.dispose();
  });
});

describe("the other sessions sharing a checkout", () => {
  const STRANGER = "7f2c9d10-4b3a-4e55-9a01-6c7d8e9f0a1b";

  /**
   * One session's row of its own, and one root another session left in the same
   * checkout: `o` is the only key that brings the second into view (ticket #27).
   */
  function twoSessions(): FakeSource {
    const source = new FakeSource();
    source.rows = [view("bg-a1b2c", { name: "web build" })];
    source.otherRows = [{ ...view("bg-x1x2x", { name: "deploy the edge" }), sessionId: STRANGER }];
    return source;
  }

  it("keeps another session's rows off the page until o asks for them", async () => {
    const source = twoSessions();
    const { panel, drawn } = await openOn("processes", source, () => 13_000, plainTheme());
    await panel.settle();

    expect(drawn()).not.toContain("deploy the edge");
    // The counts speak for this session only: another session's run is not ours.
    expect(drawn()).toContain("Running 1");

    panel.handleInput("o");
    await panel.settle();
    const revealed = drawn();
    expect(revealed).toContain("deploy the edge");
    // The row is tagged with the session it came from, shortened to fit a column.
    expect(revealed).toContain("@7f2c9d");
    expect(revealed).toContain("Running 1");

    panel.handleInput("o");
    await panel.settle();
    expect(drawn()).not.toContain("deploy the edge");

    panel.dispose();
  });

  it("lets a query reach another session's row only behind o", async () => {
    const source = twoSessions();
    const { panel, drawn } = await openOn("processes", source, () => 13_000, plainTheme());
    await panel.settle();

    panel.handleInput("/");
    for (const character of "dpl") panel.handleInput(character);
    await panel.settle();
    // The row exists, but `o` is what makes it part of this page.
    expect(drawn()).toContain("Nothing on this page matches the search");

    panel.handleInput("\x1bq");
    panel.handleInput("o");
    await panel.settle();
    expect(drawn()).toContain("deploy the edge");
    expect(drawn()).not.toContain("web build");

    panel.dispose();
  });

  it("stops and reruns nothing on another session's row", async () => {
    const source = twoSessions();
    const { panel, drawn } = await openOn("processes", source, () => 13_000, plainTheme());
    await panel.settle();

    panel.handleInput("o");
    await panel.settle();
    panel.handleInput(DOWN);
    panel.handleInput("k");
    await panel.settle();
    expect(source.stopped).toEqual([]);
    expect(drawn()).toContain("another session's task is read-only here");

    panel.handleInput("R");
    await panel.settle();
    expect(source.reran).toEqual([]);

    // Nor does "stop all" reach across: only this session's own row stops.
    panel.handleInput("a");
    await panel.settle();
    expect(source.stopped).toEqual(["bg-a1b2c"]);

    panel.dispose();
  });

  it("names the whole session in the detail and reads its output from there", async () => {
    const source = twoSessions();
    source.tails.set("bg-x1x2x", { text: "edge ok", lines: 1, truncated: false });
    const { panel, drawn } = await openOn("processes", source, () => 13_000, plainTheme());
    await panel.settle();

    panel.handleInput("o");
    await panel.settle();
    panel.handleInput(DOWN);
    panel.handleInput(ENTER);
    await panel.settle();

    const text = drawn();
    expect(text).toContain("deploy the edge");
    // A six-character tag cannot be the whole truth, so the detail spells it out.
    expect(text).toContain(STRANGER);
    expect(source.tailed).toContain("bg-x1x2x");
    expect(source.tailedFrom).toContain(STRANGER);

    panel.dispose();
  });
});

/**
 * One render, with the proof that not a single line crossed the width it was given.
 * The narrow width is the one ADR-0017 holds the panel to.
 */
function expectFits(panel: TasksPanel, width: number): readonly string[] {
  const lines = panel.render(width);
  for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(width);
  return lines;
}

describe("the frame never draws past the terminal", () => {
  const NARROW = 70;

  it("keeps a long row inside 70 columns and holds its shape", async () => {
    const source = new FakeSource();
    source.rows = [
      view("bg-a1b2c", {
        name: "a background build whose name runs well past the border",
        status: "running",
      }),
    ];
    const { panel } = openPanel(source, () => 13_000, plainTheme());
    await panel.settle();

    const lines = expectFits(panel, NARROW);
    const row = lines.find((line) => line.includes("›"));
    expect(row).toBeDefined();
    // Border, marker, border: the name gives way, the row does not.
    // No border: the row starts at its marker and stays inside the width.
    expect(row?.startsWith(" ›")).toBe(true);
    expect(row).not.toContain("│");
    expect(row).toContain("bg-a1b2c");
    expect(row).toContain("running");

    panel.dispose();
  });

  it("cuts a detail page's title and drops the keys that cannot fit", async () => {
    const source = new FakeSource();
    source.rows = [
      view("bg-a1b2c", {
        name: "a process whose name is long enough to cross the border of any terminal",
        command: "npm run build -- --mode production --watch --poll --no-cache --verbose",
      }),
    ];
    const { panel } = openPanel(source, () => 13_000, plainTheme());
    await panel.settle();
    panel.handleInput(ENTER);
    await panel.settle();

    const text = expectFits(panel, NARROW).join("\n");
    expect(text).toContain("…");
    // A shortened footer is still a whole list of keys, never one cut mid-word.
    expect(text).toContain("← list");
    expect(text).toContain("alt+q");

    panel.dispose();
  });

  it("keeps a page's empty state inside 70 columns", async () => {
    const source = new FakeSource();
    const { panel } = await openOn("loops", source, () => 13_000, plainTheme());
    await panel.settle();

    const text = expectFits(panel, NARROW).join("\n");
    expect(text).toContain("No loops here");
    expect(text).toContain("…");

    panel.dispose();
  });

  it("keeps a search result and an empty search inside 70 columns", async () => {
    const source = new FakeSource();
    source.rows = [
      view("bg-a1b2c", {
        name: "a web build whose name runs well past the border of the panel",
        command: "npm run build",
      }),
    ];
    const { panel } = openPanel(source, () => 13_000, plainTheme());
    await panel.settle();

    panel.handleInput("/");
    for (const character of "build") panel.handleInput(character);
    let text = expectFits(panel, NARROW).join("\n");
    expect(text).toContain("search: build");
    // The hit keeps its id and its numbers; the name gives way, as on every row.
    expect(text).toContain("bg-a1b2c");
    expect(text).not.toContain("runs well past the border");

    for (const character of "zzz") panel.handleInput(character);
    text = expectFits(panel, NARROW).join("\n");
    expect(text).toContain("Nothing on this page matches the search");

    panel.dispose();
  });

  it("keeps an iteration page inside 70 columns", async () => {
    const source = new FakeSource();
    source.rows = [
      loopView("loop01", {
        name: "review loop",
        fires: 1,
        iterations: [
          iterationOf(1, [
            callOf("call-1", "bash", "npm test -- --reporter=verbose --runInBand --silent"),
          ]),
        ],
      }),
    ];
    const { panel } = await openOn("loops", source, () => 13_000, plainTheme());
    await panel.settle();
    panel.handleInput(ENTER);
    await panel.settle();
    panel.handleInput(ENTER);
    await panel.settle();

    const text = expectFits(panel, NARROW).join("\n");
    expect(text).toContain("calls");

    panel.dispose();
  });

  it("wraps a prompt preview's long line and keeps the block's own column", async () => {
    const source = new FakeSource();
    const path = "/work/.pi/tasks/session/prompts/loop01.md";
    const long =
      "review the diff of every changed file, run the full suite under the release profile, then report";
    source.prompts.set("loop01", { path, lines: [long], changedAt: CLOCK });
    source.rows = [
      loopView("loop01", {
        name: "review loop",
        prompt: longSeedPrompt(),
        iterations: [iterationOf(1)],
      }),
    ];
    // A pane taller than a real one, so the field budget keeps the prompt block: this
    // case is about the width a preview line wraps in, not about what a short pane drops.
    const { panel } = openPanel(source, () => 13_000, plainTheme(), 80);
    await panel.settle();
    panel.handleInput(tabKey("loops"));
    await panel.settle();
    panel.handleInput(ENTER);
    await panel.settle();

    // A wide pane continues the preview at the labelled value's own column, and the
    // whole line is on the page: wrapped, never cut with an ellipsis (ADR-0019).
    const wide = expectFits(panel, NARROW).join("\n");
    expect(wide).toContain(`${" ".repeat(LABEL_WIDTH)}review the diff`);
    expect(wide).toContain("then report");

    // A narrow pane keeps the same promise at the page's own 2-column indent.
    const narrow = expectFits(panel, 50).join("\n");
    expect(narrow).toContain("  review the diff");
    expect(narrow).toContain("then report");

    panel.dispose();
  });

  it("wraps the error a loop's fire died with instead of cutting it", async () => {
    const source = new FakeSource();
    const error =
      "529 overloaded_error: the provider is busy, retried three times, then gave up on the turn";
    source.rows = [
      loopView("loop01", {
        name: "review loop",
        fires: 4,
        consecutiveFailures: 2,
        lastError: error,
        lastFailureAt: CLOCK,
        iterations: [iterationOf(4)],
      }),
    ];
    // Taller than a real pane, so the field budget keeps the block this case is
    // about; the point is the column the error wraps in, not what a short pane drops.
    const { panel } = openPanel(source, () => 13_000, plainTheme(), 80);
    await panel.settle();
    panel.handleInput(tabKey("loops"));
    await panel.settle();
    panel.handleInput(ENTER);
    await panel.settle();

    // A long provider message is wrapped under its label's column, never cut: the
    // part that explains the failure is usually its tail (ADR-0019, ticket #50).
    const narrow = expectFits(panel, 50).join("\n");
    expect(narrow).toContain("Last error:");
    // Read back with the borders and the wrapped lines joined: the whole message is
    // on the page, in order, which a cut one could not be.
    const page = narrow.split("│").join(" ").replace(/\s+/g, " ");
    expect(page).toContain(error);

    panel.dispose();
  });

  it("drops a row's numbers rather than pushing the border wider", async () => {
    const source = new FakeSource();
    source.rows = [loopView("loop01", { name: "review loop", fires: 45 }, 30_000, 40 * 60_000)];
    const { panel } = await openOn("loops", source, () => 13_000, plainTheme());
    await panel.settle();

    expect(panel.render(120).join("\n")).toContain("45 fires");

    // Every width keeps the invariant; the numbers go before the row does.
    for (const width of [70, 60, 50, 44, 38]) expectFits(panel, width);
    const narrow = panel.render(38).join("\n");
    expect(narrow).not.toContain("45 fires");
    expect(narrow).toContain("review loop");

    panel.dispose();
  });
});

/**
 * A Herdr pane is not a 100-column terminal. These cases drive the page at the
 * size a reader actually has: the overlay keeps the first rows it is handed, so
 * anything past the pane's height is gone, and the bottom of a page is where the
 * tail a reader came for sits.
 */
describe("a pane too narrow and too short for the full page", () => {
  /** A half-screen pane beside another one. */
  const PANE_WIDTH = 27;
  const PANE_ROWS = 14;

  it("splits the pane's rows between the fields and the window under them", () => {
    expect(detailRows(40, 3)).toEqual({ fields: 18, window: DETAIL_OUTPUT_LINES });
    // A 14-row pane has room for the three-line tail minimum and one field: the tail wins.
    expect(detailRows(PANE_ROWS, 3)).toEqual({ fields: 1, window: 3 });
    expect(detailRows(20, 2, LIST_VISIBLE_ROWS, 2)).toEqual({ fields: 9, window: 2 });
  });

  it("draws no more rows than the pane holds, and keeps the output tail", async () => {
    const source = new FakeSource();
    source.rows = [view("bg-narrow1")];
    source.tails.set("bg-narrow1", tailOf(numberedOutput(20)));
    const { panel, render } = openPanel(source, () => 13_000, plainTheme(), PANE_ROWS);
    await panel.settle();
    panel.handleInput(ENTER);
    await panel.settle();

    const lines = render(PANE_WIDTH);
    // The overlay slices from the top, so a body taller than the pane is itself
    // whatever the reader is not shown.
    expect(lines.length).toBeLessThanOrEqual(PANE_ROWS);
    for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(PANE_WIDTH);
    const text = lines.join("\n");
    expect(text).toContain("Output tail:");
    expect(text).toContain("output-20");

    panel.dispose();
  });

  it("names the fields a short pane had to drop", async () => {
    const source = new FakeSource();
    source.rows = [view("bg-short1")];
    const { panel, render } = openPanel(source, () => 13_000, plainTheme(), 22);
    await panel.settle();
    panel.handleInput(ENTER);
    await panel.settle();

    const lines = render(WIDTH);
    const text = lines.join("\n");
    expect(lines.length).toBeLessThanOrEqual(22);
    expect(text).toContain("Name:");
    expect(text).toContain("more field");
    expect(text).toContain("a taller pane shows them");

    panel.dispose();
  });

  it("wraps a long value instead of cutting it to an ellipsis", () => {
    const panel = { renderWidth: PANE_WIDTH, theme: plainTheme() } as unknown as PanelView;
    // The frame keeps two columns for its border, which is what a wrapped value
    // still has to fit inside.
    const lines = block(panel, "Command", "node build.js --nightly --watch");
    for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(PANE_WIDTH - 2);
    const text = lines.map((line) => line.trim()).join(" ");
    expect(text).not.toContain("…");
    expect(text).toContain("--watch");
    expect(text).toContain("node build.js");
  });
});

/**
 * Every key a footer row prints, exercised for real.
 *
 * A footer is a promise: `f filter` on the row means the key does something from the
 * page that draws it. Printing a key that page ignores is the bug this catches, and
 * comparing a whole state snapshot means "did something" is not limited to what the
 * frame happens to show — a plain theme paints no selection, and `c` answers in the
 * notice line rather than in the rows.
 */
describe("the keys the footers print", () => {
  /** One ` · ` segment per key; `↑/↓` and `1/2/3` are two and three keys, not two words. */
  function footerKeys(row: string): string[] {
    return row
      .split(" · ")
      .map((segment) => segment.split(" ")[0] ?? "")
      .flatMap((token) => token.split("/"))
      .filter((token) => token.length > 0);
  }

  const listKeys = footerKeys(LIST_KEYS[0] ?? "");
  const detailKeys = footerKeys(PROCESS_KEYS[0] ?? "");
  /**
   * A footer prints glyphs; the terminal sends sequences. Feeding the glyph back in
   * tests nothing — `↑` is one character the panel never sees — so each printed key is
   * translated to what a terminal actually delivers.
   */
  const PRESS: Record<string, string> = {
    "↑": UP,
    "↓": DOWN,
    "←": LEFT,
    Enter: ENTER,
    "alt+q": "\u001bq",
  };
  const press = (key: string): string => PRESS[key] ?? key;
  /** A tail long enough that one scroll step moves the window. */
  const LONG_TAIL: OutputTail = {
    text: Array.from({ length: 60 }, (_, index) => `line ${String(index + 1)}`).join("\n"),
    lines: 60,
    truncated: true,
  };

  function listSource(): FakeSource {
    const source = new FakeSource();
    source.rows = [view("run1"), view("done1", { status: "completed", exitCode: 0 }), view("run2")];
    source.tails.set("run1", LONG_TAIL);
    source.tails.set("done1", LONG_TAIL);
    return source;
  }

  /** Everything a key could have moved: the page, the mode, and what the store was asked. */
  function snapshot(panel: TasksPanel, source: FakeSource, done: ReturnType<typeof vi.fn>): string {
    return JSON.stringify({
      mode: panel.mode,
      tab: panel.tab,
      filter: panel.filter,
      showOthers: panel.showOthers,
      selectedId: panel.selectedId,
      listTop: panel.listTop,
      searching: panel.searching,
      query: panel.query,
      notice: panel.notice,
      scrollBack: panel.scrollBack,
      following: panel.following,
      detailId: panel.detailId,
      stopped: source.stopped,
      reran: source.reran,
      tailed: source.tailed,
      done: done.mock.calls.length,
      frame: panel.render(WIDTH).join("\n"),
    });
  }

  it("answers every key the list footer prints", async () => {
    // `↑` clamps on the first row and `R` only reruns a finished one, so those two
    // need the cursor moved first; the rest answer from the row the panel opens on.
    const startOn: Record<string, readonly string[]> = { "↑": [DOWN], R: [DOWN], "1": ["2"] };
    for (const key of listKeys) {
      const source = listSource();
      const opened = openPanel(source);
      await opened.panel.settle();
      for (const step of startOn[key] ?? []) opened.panel.handleInput(step);
      await opened.panel.settle();

      const before = snapshot(opened.panel, source, opened.done);
      opened.panel.handleInput(press(key));
      await opened.panel.settle();

      expect(snapshot(opened.panel, source, opened.done), `the list ignores ${key}`).not.toBe(
        before,
      );
      opened.panel.dispose();
    }
  });

  it("answers every key the detail footer prints", async () => {
    // `k` needs something still running to stop; `R` needs something finished to
    // rerun. Same page, two rows, which is why the opener is per key.
    const openRow: Record<string, string> = { R: "done1", k: "run1" };
    const detailStartOn: Record<string, readonly string[]> = { "↓": [UP] };
    for (const key of detailKeys) {
      const source = listSource();
      const opened = openPanel(source);
      await opened.panel.settle();
      // Opened the way a reader opens it — Enter on the row — so the tail is read and
      // the page starts on its newest line; assigning `mode` alone leaves it empty.
      opened.panel.selectedId = openRow[key] ?? "run1";
      opened.panel.handleInput(ENTER);
      await opened.panel.settle();
      // A detail opens on its newest line, where `↓` correctly has nowhere to go;
      // scrolling back first is what gives it somewhere to return to.
      for (const step of detailStartOn[key] ?? []) opened.panel.handleInput(step);
      await opened.panel.settle();

      const before = snapshot(opened.panel, source, opened.done);
      opened.panel.handleInput(press(key));
      await opened.panel.settle();

      expect(snapshot(opened.panel, source, opened.done), `the detail ignores ${key}`).not.toBe(
        before,
      );
      opened.panel.dispose();
    }
  });
});

describe("wake sources and event loops", () => {
  it("lists every source state, listeners, event time and error without lock fields", async () => {
    const source = new FakeSource();
    source.wakeSourceRows = [
      {
        id: "presence",
        layer: "user",
        state: "found",
        describe: "tab presence",
        exclusive: false,
        listeners: [source.sessionId, "other1234-session"],
        lastEventAt: CLOCK - 120_000,
        lastError: "provider timed out",
      },
      {
        id: "browser-tabs",
        layer: "project",
        state: "pending",
        exclusive: false,
        reason: "untrusted source",
        listeners: [],
      },
      {
        id: "legacy",
        layer: "user",
        state: "skipped",
        exclusive: false,
        reason: "imports a dependency",
        listeners: [],
      },
      {
        id: "broken",
        layer: "project",
        state: "failed",
        exclusive: false,
        reason: "start() is not a function",
        listeners: [],
      },
    ];
    source.rows = [eventLoopView("evt1")];
    const opened = openPanel(source, () => CLOCK);
    await opened.panel.settle();

    const frame = opened.render(200).join("\n");
    expect(frame).toContain(
      "Wake sources 4 · 1 listening · 1 pending · 1 skipped · 1 failed · w details",
    );
    expect(frame).not.toContain("presence [user]");
    expect(frame).not.toMatch(/heartbeat|lock/i);

    opened.panel.handleInput("w");
    await opened.panel.settle();
    let sourcePage = opened.render(200).join("\n");
    expect(sourcePage).toContain("source: presence");
    expect(sourcePage).toContain("found · listeners this session, @other1");
    expect(sourcePage).toContain("tab presence · event 2m ago · error provider timed out");

    opened.panel.handleInput("\t");
    await opened.panel.settle();
    sourcePage = opened.render(200).join("\n");
    expect(sourcePage).toContain("source: browser-tabs");
    expect(sourcePage).toContain("pending confirmation · listeners none");
    expect(sourcePage).toContain("event never · error none");

    opened.panel.handleInput("\t");
    await opened.panel.settle();
    expect(opened.render(200).join("\n")).toContain("skipped: imports a dependency");

    opened.panel.handleInput("\t");
    await opened.panel.settle();
    const brokenPage = opened.render(200).join("\n");
    expect(brokenPage).toContain("source: broken");
    expect(brokenPage).toContain("load failed: start() is not a function");
    expect(brokenPage).not.toMatch(/heartbeat|lock/i);
    opened.panel.dispose();
  });

  it("marks exclusive sources and shows a warning notice without blocking", async () => {
    const source = new FakeSource();
    const notice =
      'exclusive wake source "port": another session is already listening (@other1); listening is still allowed (not blocked)';
    source.wakeSourceRows = [
      {
        id: "port",
        layer: "user",
        state: "found",
        describe: "serial port",
        exclusive: true,
        listeners: [source.sessionId, "other1234-session"],
        exclusiveNotice: notice,
      },
      {
        id: "shared",
        layer: "user",
        state: "found",
        describe: "shared",
        exclusive: false,
        listeners: [],
      },
    ];
    source.rows = [eventLoopView("evt1", { trigger: { source: "port" } })];
    const opened = openPanel(source, () => CLOCK);
    await opened.panel.settle();
    const frame = opened.render(200).join("\n");
    expect(frame).toContain("Wake sources 2 · 1 listening · 1 notice");
    expect(frame).not.toContain("port [user] found");
    expect(frame).toContain(notice);
    opened.panel.handleInput("w");
    await opened.panel.settle();
    const page = opened.render(200).join("\n");
    expect(page).toContain("source: port");
    expect(page).toContain("found · listeners this session, @other1 · exclusive");
    expect(page).not.toContain("source: shared");
    expect(wakeSourceAreaRows({ wakeSources: source.wakeSourceRows } as unknown as PanelView)).toBe(
      2,
    );
    expect(
      wakeSourceAreaRows({
        wakeSources: [
          source.wakeSourceRows[1],
          { ...(source.wakeSourceRows[1] ?? {}), id: "other-shared" },
        ],
      } as unknown as PanelView),
    ).toBe(1);
    opened.panel.dispose();
  });

  it("shows an event loop row with its source and listening state", async () => {
    const source = new FakeSource();
    source.rows = [eventLoopView("evt1", { lastFireAt: CLOCK - 60_000 })];
    const opened = await openOn("loops", source, () => CLOCK);

    const frame = opened.render(200).join("\n");
    expect(frame).toContain("loop evt1");
    expect(frame).toContain("source presence");
    expect(frame).toContain("listening");
    opened.panel.dispose();
  });

  it("shows canonical params on source rows and event loop rows", async () => {
    const source = new FakeSource();
    source.wakeSourceRows = [
      {
        id: "presence",
        params: { b: 2, a: 1 },
        layer: "user",
        state: "found",
        describe: "tab presence",
        exclusive: false,
        listeners: [source.sessionId],
      },
      {
        id: "other",
        layer: "user",
        state: "found",
        describe: "tab presence",
        exclusive: false,
        listeners: [],
      },
    ];
    source.rows = [eventLoopView("evt1", { params: { b: 2, a: 1 } })];
    const opened = await openOn("loops", source, () => CLOCK);

    let frame = opened.render(200).join("\n");
    expect(frame).toContain("Wake sources 2 · 1 listening · w details");
    expect(frame).toContain('source presence {"a":1,"b":2}');
    opened.panel.handleInput("w");
    await opened.panel.settle();
    frame = opened.render(200).join("\n");
    expect(frame).toContain('source: presence {"a":1,"b":2}');
    expect(frame).toContain("found · listeners this session");
    opened.panel.handleInput("\t");
    await opened.panel.settle();
    frame = opened.render(200).join("\n");
    expect(frame).toContain("source: other");
    expect(frame).toContain("found · listeners none");
    opened.panel.dispose();
  });

  it("keeps event loops under the guard filter when they had refused fires", async () => {
    const source = new FakeSource();
    source.rows = [
      eventLoopView("evt1", { consecutiveRefusals: 2 }),
      loopView("plain"),
      view("proc1"),
    ];
    const opened = await openOn("loops", source, () => CLOCK);
    pressFilter(opened.panel, "guard");
    await opened.panel.settle();

    const frame = opened.drawn();
    expect(frame).toContain("loop evt1");
    expect(frame).not.toContain("loop plain");
    expect(frame).not.toContain("task proc1");
    opened.panel.dispose();
  });
});

describe("refresh cadence", () => {
  it("refreshes a live page every second and a settled page every five", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const liveSource = new FakeSource();
    liveSource.rows = [view("run1")];
    const live = new TasksPanel({
      tui: { requestRender: () => undefined, terminal: { rows: 20 } },
      theme: plainTheme(),
      done: () => undefined,
      source: liveSource,
      now: () => CLOCK,
    });
    const settledSource = new FakeSource();
    settledSource.rows = [view("done1", { status: "completed", exitCode: 0 })];
    const settled = new TasksPanel({
      tui: { requestRender: () => undefined, terminal: { rows: 20 } },
      theme: plainTheme(),
      done: () => undefined,
      source: settledSource,
      now: () => CLOCK,
    });
    try {
      await live.settle();
      await settled.settle();
      expect(liveSource.listCalls).toBe(1);
      expect(settledSource.listCalls).toBe(1);

      await vi.advanceTimersByTimeAsync(REFRESH_MS);
      await live.settle();
      await settled.settle();
      expect(liveSource.listCalls).toBe(2);
      expect(settledSource.listCalls).toBe(1);

      await vi.advanceTimersByTimeAsync(IDLE_REFRESH_MS - REFRESH_MS);
      await live.settle();
      await settled.settle();
      expect(settledSource.listCalls).toBe(2);
    } finally {
      live.dispose();
      settled.dispose();
      vi.useRealTimers();
    }
  });
});

describe("wake history views", () => {
  function withHistory(
    source: FakeSource,
    histories: Record<string, readonly WakeHistoryEntry[]>,
  ): FakeSource & { readonly historyReads: string[] } {
    const historyReads: string[] = [];
    return Object.assign(source, {
      historyReads,
      async wakeHistory(id: string): Promise<readonly WakeHistoryEntry[]> {
        historyReads.push(id);
        return histories[id] ?? [];
      },
    });
  }

  it("shows an event loop's filtered wake history newest first and caps the page at ten rows", async () => {
    const source = new FakeSource();
    source.rows = [eventLoopView("evt1")];
    const history: WakeHistoryEntry[] = [
      {
        at: CLOCK - 13_000,
        source: "presence",
        key: "other-loop-event",
        outcomes: [{ loopId: "other", outcome: "woke" }],
      },
      ...Array.from({ length: 12 }, (_, age) => ({
        at: CLOCK - (11 - age) * 1000,
        source: "presence",
        key: age === 11 ? "newest" : `k${String(11 - age)}`,
        outcomes: [
          { loopId: "evt1", outcome: age === 11 ? ("woke" as const) : ("deduped" as const) },
        ],
      })),
    ];
    const wired = withHistory(source, { presence: history });
    const opened = await openOn("loops", wired, () => CLOCK);
    opened.panel.handleInput(ENTER);
    await opened.panel.settle();

    const frame = opened.render(160).join("\n");
    expect(wired.historyReads).toContain("presence");
    expect(frame).toContain("History");
    expect(frame).toContain(`${formatClockTime(CLOCK)} newest woke`);
    expect(frame).toContain("… 2 older");
    expect(frame.indexOf("newest")).toBeLessThan(frame.indexOf(" k1 "));
    expect(frame).not.toContain("other-loop-event");
    opened.panel.dispose();
  });

  it("opens a source page with w, walks sources with tab and returns with left", async () => {
    const source = new FakeSource();
    source.wakeSourceRows = [
      {
        id: "presence",
        layer: "user",
        state: "found",
        describe: "tab presence",
        exclusive: false,
        listeners: [source.sessionId],
      },
      {
        id: "browser",
        layer: "project",
        state: "found",
        describe: "browser tabs",
        exclusive: false,
        listeners: [],
      },
    ];
    source.rows = [eventLoopView("evt1")];
    const wired = withHistory(source, {
      presence: [
        {
          at: CLOCK,
          source: "presence",
          key: "incoming",
          outcomes: [
            { loopId: "evt1", outcome: "woke" },
            { loopId: "", outcome: "invalid" },
          ],
        },
      ],
      browser: [],
    });
    const opened = await openOn("loops", wired, () => CLOCK);
    opened.panel.handleInput("w");
    await opened.panel.settle();

    expect(opened.panel.mode).toBe("source");
    expect(opened.panel.sourceId).toBe("presence");
    let frame = opened.render(160).join("\n");
    expect(frame).toContain("source: presence");
    expect(frame).toContain("Wake history · 1");
    expect(frame).toContain(`${formatClockTime(CLOCK)} incoming evt1 woke · source invalid`);

    opened.panel.handleInput("\t");
    await opened.panel.settle();
    expect(opened.panel.sourceId).toBe("browser");
    frame = opened.render(160).join("\n");
    expect(frame).toContain("source: browser");
    expect(frame).toContain("no wake events recorded yet");

    opened.panel.handleInput(LEFT);
    expect(opened.panel.mode).toBe("list");
    opened.panel.dispose();
  });

  it("keeps the History section inside a short pane's row budget", async () => {
    const source = new FakeSource();
    source.rows = [eventLoopView("evt1")];
    const history: WakeHistoryEntry[] = Array.from({ length: 12 }, (_, age) => ({
      at: CLOCK - (11 - age) * 1000,
      source: "presence",
      key: `h${String(age)}`,
      outcomes: [{ loopId: "evt1", outcome: "woke" as const }],
    }));
    const wired = withHistory(source, { presence: history });
    const opened = openPanel(wired, () => CLOCK, plainTheme(), 14);
    await opened.panel.settle();
    opened.panel.handleInput(tabKey("loops"));
    await opened.panel.settle();
    opened.panel.handleInput(ENTER);
    await opened.panel.settle();

    const lines = opened.render(60);
    expect(lines.length).toBeLessThanOrEqual(14);
    for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(60);
    const text = lines.join("\n");
    expect(text).toContain("History");
    expect(text).toContain("h11");
    opened.panel.dispose();
  });

  it("pages through a long source history inside the pane budget", async () => {
    const source = new FakeSource();
    source.wakeSourceRows = [
      {
        id: "presence",
        layer: "user",
        state: "found",
        describe: "tab presence",
        exclusive: false,
        listeners: [],
      },
    ];
    const longHistory: WakeHistoryEntry[] = Array.from({ length: 30 }, (_, index) => ({
      at: CLOCK - (29 - index) * 1000,
      source: "presence",
      key: `s${String(index)}`,
      outcomes: [{ loopId: "evt1", outcome: "woke" as const }],
    }));
    const wired = withHistory(source, { presence: longHistory });
    const opened = openPanel(wired, () => CLOCK, plainTheme(), 20);
    await opened.panel.settle();
    opened.panel.handleInput("w");
    await opened.panel.settle();

    const lines = opened.render(60);
    expect(lines.length).toBeLessThanOrEqual(20);
    for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(60);
    let frame = lines.join("\n");
    expect(frame).toContain("s29");
    expect(frame).toContain("Showing 1-2 of 30");

    opened.panel.handleInput(DOWN);
    frame = opened.render(60).join("\n");
    expect(frame).toContain("Showing 2-3 of 30");

    opened.panel.handleInput("\u001b[6~");
    frame = opened.render(60).join("\n");
    expect(frame).toContain("Showing 4-5 of 30");

    opened.panel.handleInput("\u001b[5~");
    frame = opened.render(60).join("\n");
    expect(frame).toContain("Showing 2-3 of 30");
    opened.panel.dispose();
  });
});
