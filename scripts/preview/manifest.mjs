// Declarative preview manifest: the single source for every rendered frame,
// still image, caption, mark, and measured-layout expectation.
export const LIMITS = {
  maxLoopMs: 36_000, // hard byte-gate ceiling kept from the long tour
  maxBytes: 1024 * 1024,
};

export const TITLE = "~/work/storefront  ·  /pretty-task-tasks";
export const TRANSCRIPT_TITLE = "~/work/storefront";
export const EDITOR_TITLE = "~/work/storefront  ·  composer and summary";
export const TOUR_TITLE = "~/pi-pretty-task";

export const SURFACES = [
  "session:transcript",
  "card:detach",
  "panel:list",
  "panel:task-detail",
  "panel:follow",
  "panel:filter",
  "panel:search",
  "panel:loops",
  "panel:loop-detail",
  "panel:iteration",
  "panel:source-detail",
];

// Main README gif: one causal chain from a blocking command to a reusable search.
const MAIN_TOUR = [
  {
    label: "session:prompt",
    ms: 1600,
    key: "Enter",
    surface: "session:transcript",
    action: "type a long command",
    result: "it blocks the front of the session",
    mark: "long command blocks the front",
    hint: "ctrl+shift+b moves one waiting command to the background; Esc on a blocked call ends its wait",
  },
  {
    label: "session:thinking",
    ms: 1000,
    key: "",
    surface: "session:transcript",
    action: "press Enter",
    result: "the agent starts thinking",
    mark: "Enter starts the turn",
  },
  {
    label: "session:tool",
    ms: 1700,
    key: "",
    surface: "session:transcript",
    action: "run the build in front",
    result: "the command waits on the session",
    mark: "the build runs in the front",
  },
  {
    label: "session:detach",
    ms: 2000,
    key: "ctrl+shift+b",
    surface: "session:transcript",
    action: "press ctrl+shift+b",
    result: "a receipt keeps its task id",
    mark: "moves the call to the background",
    focus: { contains: "moved to bg-" },
    spotlight: true,
  },
  {
    label: "session:card",
    ms: 1700,
    key: "",
    surface: "card:detach",
    action: "the task card arrives",
    result: "task id and stop commands",
    mark: "a task card arrives with its id",
    spotlight: true,
  },
  {
    label: "story:start",
    ms: 1500,
    key: "Shift+↓",
    surface: "panel:list",
    action: "open the task panel",
    result: "the task list, six filters",
    mark: "Shift+↓ opens the task panel",
    spotlight: true,
  },
  {
    label: "story:open the log",
    ms: 1300,
    key: "Enter",
    surface: "panel:task-detail",
    action: "open the task log",
    result: "the log tail and follow hint",
    mark: "Enter opens the task log",
  },
  {
    label: "story:follow",
    ms: 1100,
    key: "r",
    surface: "panel:follow",
    action: "follow the task",
    result: "new output arrives",
    mark: "r follows the task output",
  },
  {
    label: "story:finished",
    ms: 1600,
    key: "",
    surface: "panel:list",
    action: "the task ends",
    result: "the list shows exit 0",
    mark: "the finished line carries exit 0",
  },
  {
    label: "story:filter running",
    ms: 1000,
    key: "f",
    surface: "panel:filter",
    action: "press f",
    result: "running tasks only",
    mark: "f filters the list",
  },
  {
    label: "story:filter failed",
    ms: 1700,
    key: "f",
    surface: "panel:filter",
    action: "press f again",
    result: "failed tasks only",
    mark: "the filter keeps only failed tasks",
  },
  {
    label: "story:search",
    ms: 1300,
    key: "/",
    surface: "panel:search",
    action: "press /",
    result: "the query box opens",
    mark: "/ searches the visible tasks",
    spotlight: true,
  },
  {
    label: "story:keep the query",
    ms: 1800,
    key: "alt+q",
    surface: "panel:search",
    action: "type a query, then alt+q",
    result: "the query stays in the filter row",
    mark: "alt+q leaves the search with the query kept",
    hint: "Shift+↓ opens this panel at any time; /pretty-task-tasks does the same while typing",
  },
];

// Topic gif: scheduled/command loops and the iteration record a wake leaves.
const LOOP_TOUR = [
  {
    label: "loops:prompt",
    ms: 1300,
    key: "Enter",
    surface: "session:transcript",
    action: "ask for two loops",
    result: "a prompt loop and a command loop",
    mark: "two loops are created from one prompt",
    hint: "a 10m prompt loop wakes the model; a 5m command loop runs its shell command on each fire",
  },
  {
    label: "loops:tool",
    ms: 1600,
    key: "",
    surface: "session:transcript",
    action: "call loop create twice",
    result: "each loop gets its own schedule",
    mark: "the prompts run on every schedule",
  },
  {
    label: "loops:result",
    ms: 1400,
    key: "",
    surface: "session:transcript",
    action: "the loops start",
    result: "a wake leaves a card in the transcript",
    mark: "a loop wake leaves a card in the transcript",
  },
  {
    label: "iteration:loops",
    ms: 1400,
    key: "2",
    surface: "panel:loops",
    action: "open the loops tab",
    result: "command and prompt loops in one list",
    mark: "The loops tab lists every schedule",
  },
  {
    label: "iteration:older loop 1",
    ms: 1200,
    key: "↓",
    surface: "panel:loops",
    action: "walk the loop rows",
    result: "the selected schedule keeps its fire strip",
    mark: "a prompt loop keeps its fire strip",
  },
  {
    label: "iteration:older loop 2",
    ms: 1200,
    key: "↓",
    surface: "panel:loops",
    action: "keep walking",
    result: "scheduled and event loops share one list",
    mark: "loops share one list",
  },
  {
    label: "iteration:open loop",
    ms: 1500,
    key: "Enter",
    surface: "panel:loop-detail",
    action: "open the prompt loop",
    result: "fires and iterations in one place",
    mark: "the prompt loop page holds its fires",
  },
  {
    label: "iteration:open fire",
    ms: 2000,
    key: "Enter",
    surface: "panel:iteration",
    action: "open one iteration",
    result: "the tool calls that wake made",
    mark: "an iteration lists its tool calls",
  },
  {
    label: "cmd-loop:open the loop",
    ms: 2200,
    key: "Enter",
    surface: "panel:loop-detail",
    action: "open a command loop",
    result: "each fire with its outcome and exit code",
    mark: "a command loop records every fire",
    hint: "open one fire to read every tool call the model made in that turn",
  },
];

// Topic gif: built-in GitHub and custom wake sources, all sample data.
const SOURCE_TOUR = [
  {
    label: "sources:prompt",
    ms: 1300,
    key: "Enter",
    surface: "session:transcript",
    action: "ask for GitHub mentions",
    result: "an event loop needs a wake source",
    mark: "the prompt asks for GitHub mentions",
    hint: "wake sources are discovered per session; the github source ships with the package",
  },
  {
    label: "sources:tool",
    ms: 1600,
    key: "",
    surface: "session:transcript",
    action: "create and listen to the loop",
    result: "the source is watched for events",
    mark: "an event loop listens to a wake source",
  },
  {
    label: "sources:result",
    ms: 1400,
    key: "",
    surface: "session:transcript",
    action: "an event arrives",
    result: "the github source wakes the loop",
    mark: "the github event wakes the loop",
  },
  {
    label: "event-loop:loops",
    ms: 1400,
    key: "2",
    surface: "panel:loops",
    action: "open the loops tab",
    result: "wake sources sit above the event loops",
    mark: "Wake sources sit above event loops",
  },
  {
    label: "event-loop:older loop 1",
    ms: 1200,
    key: "↓",
    surface: "panel:loops",
    action: "walk the loop rows",
    result: "scheduled and event loops share one list",
    mark: "scheduled and event loops share one list",
  },
  {
    label: "event-loop:older loop 2",
    ms: 1200,
    key: "↓",
    surface: "panel:loops",
    action: "keep walking",
    result: "the selected row shows its source",
    mark: "the selected row shows its source",
  },
  {
    label: "event-loop:older loop 3",
    ms: 1400,
    key: "↓",
    surface: "panel:loops",
    action: "pick the event loop",
    result: "its source, listener and last event",
    mark: "the event loop names its wake source",
  },
  {
    label: "sources:builtin",
    ms: 2000,
    key: "w",
    surface: "panel:source-detail",
    action: "press w",
    result: "built-in GitHub source state and history",
    mark: "w opens a built-in source",
  },
  {
    label: "sources:custom",
    ms: 2200,
    key: "Tab",
    surface: "panel:source-detail",
    action: "press Tab",
    result: "custom presence source state and history",
    mark: "Tab switches to a custom source",
    hint: "event payloads here are sample data; the demo fixture badge marks every frame",
  },
];

/**
 * Every animation the preview pipeline owns, main gif first.
 * `fixture` renders the demo-fixture badge on every frame.
 */
export const GIFS = [
  {
    out: "preview.gif",
    fixture: true,
    minLoopMs: 18_000,
    targetLoopMs: 20_000,
    frames: MAIN_TOUR,
  },
  {
    out: "preview-loops.gif",
    fixture: true,
    minLoopMs: 12_000,
    targetLoopMs: 15_000,
    frames: LOOP_TOUR,
  },
  {
    out: "preview-sources.gif",
    fixture: true,
    minLoopMs: 12_000,
    targetLoopMs: 15_000,
    frames: SOURCE_TOUR,
  },
];

/** The main gif's frames, kept as a named export for the README checks. */
export const TOUR = MAIN_TOUR;

// Every still is declared here; output path, fixture badge, and title live together.
export const STILLS = [
  { frame: "list", out: "preview.png", fixture: true, visual: true, title: TITLE },
  { frame: "tail", out: "preview-tail.png", fixture: true, title: TITLE },
  { frame: "chain", out: "preview-chain.png", fixture: true, title: TITLE },
  { frame: "settings", out: "preview-settings.png", fixture: true, visual: true, title: TITLE },
  { frame: "detach-card", out: "preview-detach.png", fixture: true, title: TRANSCRIPT_TITLE },
  { frame: "cards", out: "preview-cards.png", fixture: true, title: TRANSCRIPT_TITLE },
  { frame: "status", out: "preview-status.png", fixture: true, title: EDITOR_TITLE },
];

/** Lookup one still by the frame label its renderer produces. */
export function stillByFrame(frame) {
  const still = STILLS.find((entry) => entry.frame === frame);
  if (still === undefined) throw new Error(`manifest has no still for frame ${frame}`);
  return still;
}
