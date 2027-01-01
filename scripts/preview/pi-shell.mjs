/**
 * The pi session shell around the real pretty-task components.
 *
 * The terminal chrome is deterministic HTML (see page.mjs); this module owns the
 * lines a reader sees inside that chrome: the transcript, the composer, the
 * summary widget and the product cards. Every product view comes from `dist/`:
 * the panel in render.mjs, and here SummaryWidget, statusLineText, the detach
 * card renderer and the transcript notice renderers.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { visibleWidth } from "@earendil-works/pi-tui";
import { defaultShortcuts } from "../../dist/tasks/base/shortcut.js";
import { LOOP_WAKE_CUSTOM_TYPE } from "../../dist/ui/loop-wake.js";
import { detachedCardRenderer, TASK_DETACHED_ENTRY_TYPE } from "../../dist/ui/notification.js";
import { SummaryWidget } from "../../dist/ui/summary-widget.js";
import { statusLineText } from "../../dist/ui/tasks-command.js";
import { CLOCK as FIXTURE_CLOCK, source } from "./fixtures.mjs";
import * as story from "./record.mjs";
import { makeTheme } from "./theme.mjs";
import { renderNotice } from "./transcript.mjs";

export const PI_WIDTH = 106;
const CARD_WIDTH = 96;
const THEME = makeTheme();
const STATUS = "~/pi-pretty-task  ·  main  ·  Shift+↓ tasks  ·  / commands";

function padPlain(text, width = PI_WIDTH) {
  return text + " ".repeat(Math.max(0, width - visibleWidth(text)));
}

function row(line = "") {
  const width = visibleWidth(line);
  if (width > PI_WIDTH) {
    throw new Error(
      `pi-shell line is ${String(width)} columns, wider than ${String(PI_WIDTH)}: ${line}`,
    );
  }
  return padPlain(line);
}

function wrapPlain(text, width) {
  const lines = [];
  let line = "";
  for (const word of text.split(" ")) {
    if (line === "") line = word;
    else if (visibleWidth(`${line} ${word}`) <= width) line = `${line} ${word}`;
    else {
      lines.push(line);
      line = word;
    }
  }
  if (line !== "") lines.push(line);
  return lines;
}

const muted = (text) => THEME.fg("muted", text);
const dim = (text) => THEME.fg("dim", text);
const accent = (text) => THEME.fg("accent", text);
const bold = (text) => THEME.bold(text);

/** A user message painted across the full transcript width. */
function userBlock(text) {
  const rows = wrapPlain(`❯ ${text}`, PI_WIDTH - 4);
  return rows.map((line) => THEME.bg("userBg", padPlain(`  ${line}`)));
}

function assistant(text) {
  return wrapPlain(text, PI_WIDTH - 4).map((line) => row(`  ${line}`));
}

function thinking() {
  return [row(`  ${dim("⠋")} ${muted("Thinking...")}`)];
}

function toolCall(name, detail, status = "") {
  const head = `  ${accent("●")} ${bold(name)}  ${detail}`;
  const lines = [row(head)];
  if (status !== "") lines.push(row(`    ${muted(status)}`));
  return lines;
}

function toolResult(text) {
  return [row(`  ${THEME.fg("success", "✓")} ${text}`)];
}

function receiptRows() {
  const text = story.STORY;
  const receipt =
    `↪ moved to ${text.id} — the user moved it off the front with ${defaultShortcuts(process.platform).release.label}. ` +
    `Still running in the background. Follow: pretty_task_bg_logs ${text.id} · Stop: pretty_task_bg_kill ${text.id}.`;
  return wrapPlain(receipt, PI_WIDTH - 4).map((line) => row(`  ${accent(line)}`));
}

function detachCardRows() {
  const component = detachedCardRenderer(defaultShortcuts(process.platform).release)(
    {
      type: "custom",
      customType: TASK_DETACHED_ENTRY_TYPE,
      data: { id: story.STORY.id, trigger: "shortcut", afterSeconds: 4 },
    },
    { expanded: false, keyText: () => "", keyHint: () => "" },
    THEME,
  );
  if (component === undefined) throw new Error("the detach card drew nothing");
  return component.render(CARD_WIDTH).map((line) => {
    const width = visibleWidth(line);
    if (width > CARD_WIDTH)
      throw new Error(`detach card line is ${String(width)} columns: ${line}`);
    return row(`  ${line}${" ".repeat(CARD_WIDTH - width)}`);
  });
}

async function summaryWidgetRows(panelSource, clock) {
  const views = await panelSource.list();
  const line = statusLineText(views.map((view) => view.task));
  const widget = new SummaryWidget({
    folded: line,
    views,
    now: () => clock,
    isExpanded: () => false,
    onToggle: () => undefined,
    theme: THEME,
  });
  return widget.render(CARD_WIDTH).map((line) => {
    const width = visibleWidth(line);
    if (width > CARD_WIDTH) {
      throw new Error(`summary widget line is ${String(width)} columns: ${line}`);
    }
    return row(`  ${line}${" ".repeat(CARD_WIDTH - width)}`);
  });
}

function noticeRows(type) {
  return renderNotice(type).map((line) => row(`  ${padPlain(line, CARD_WIDTH)}`));
}

function editor(text = "") {
  return { text, below: STATUS };
}

/** Build a pi-shell frame whose transcript is already padded to one width. */
function frame(label, badge, lines, options = {}) {
  return {
    label,
    badge,
    title: options.title ?? "~/pi-pretty-task",
    editor: options.editor ?? editor(),
    lines,
  };
}

/**
 * Main gif: a real captured session, a foreground build, the detach card and
 * the summary widget. Every task value comes from record/session.json.
 */
export async function renderPiMain() {
  story.holdInFront(1);
  const prompt = "run the build and tell me when it's done";
  const prior = [
    ...userBlock("explain the new panel layout"),
    ...assistant("The list is frameless now: one accent bar, selection on the row."),
    row(),
  ];

  const promptFrame = frame("session:prompt", "Enter", prior, { editor: editor(prompt) });

  const submitted = [...userBlock(prompt), row()];
  const thinkingFrame = frame("session:thinking", "", [
    ...submitted,
    ...assistant("I'll run the build and report back."),
    ...thinking(),
  ]);

  const toolRunning = [
    ...toolCall("bash", "npm run build", "running · 2.1s · waiting for output"),
    row(`    ${muted("ctrl+shift+b moves this command to the background")}`),
  ];
  const toolFrame = frame("session:tool", "", [
    ...submitted,
    ...assistant("I'll run the build and report back."),
    ...toolRunning,
  ]);

  story.detachFront();
  const detachFrame = frame("session:detach", "ctrl+shift+b", [
    ...submitted,
    row(`  ${muted("bash")}  ${bold("npm run build")}  ${muted("moved off the front")}`),
    ...receiptRows(),
  ]);

  const cardFrame = frame("session:card", "", [
    ...submitted,
    row(`  ${muted("bash")}  ${bold("npm run build")}  ${muted("moved off the front")}`),
    ...receiptRows(),
    row(),
    ...detachCardRows(),
    row(),
    ...(await summaryWidgetRows(story.SOURCE, story.CLOCK)),
  ]);

  return [promptFrame, thinkingFrame, toolFrame, detachFrame, cardFrame];
}

/** Loops gif opening: creating a prompt loop and a command loop, then the wake card. */
export async function renderPiLoops() {
  const prompt = "watch the deploy every 10 minutes and run a health check every 5 minutes";
  const promptFrame = frame(
    "loops:prompt",
    "Enter",
    [
      ...userBlock("set up two loops for the deploy"),
      ...assistant("Tell me the schedule and command, and I'll create both."),
      row(),
    ],
    { editor: editor(prompt) },
  );

  const submitted = [...userBlock(prompt), row()];
  const toolFrame = frame("loops:tool", "", [
    ...submitted,
    ...assistant("I'll create a prompt loop and a command loop."),
    ...toolCall("pretty_task_loop_create", "prompt · every 10m", "deployment drift check"),
    ...toolCall("pretty_task_loop_create", "command · every 5m", "npm run health"),
  ]);

  const resultFrame = frame("loops:result", "", [
    ...submitted,
    ...assistant("Both loops are scheduled."),
    ...toolResult("pretty_task_loop_create  lp-9f3kd  next in 10m"),
    ...toolResult("pretty_task_loop_create  lc-7k2m9  next in 5m"),
    ...noticeRows(LOOP_WAKE_CUSTOM_TYPE),
    row(),
    ...(await summaryWidgetRows(source, FIXTURE_CLOCK)),
  ]);

  return [promptFrame, toolFrame, resultFrame];
}

/** Sources gif opening: creating a GitHub event loop and listening to its source. */
export async function renderPiSources() {
  const prompt = "wake me when a GitHub issue or PR mentions me";
  const promptFrame = frame(
    "sources:prompt",
    "Enter",
    [
      ...userBlock("how do event loops get their events?"),
      ...assistant("A wake source feeds keys into the event loop that listens on it."),
      row(),
    ],
    { editor: editor(prompt) },
  );

  const submitted = [...userBlock(prompt), row()];
  const toolFrame = frame("sources:tool", "", [
    ...submitted,
    ...assistant("I'll create an event loop and listen to the built-in GitHub source."),
    ...toolCall("pretty_task_loop_create_event", "source github", "prompt: review mentions"),
    ...toolCall("pretty_task_loop_listen", "le-4g7k2", "github"),
  ]);

  const resultFrame = frame("sources:result", "", [
    ...submitted,
    ...assistant("The loop is listening."),
    ...toolResult("pretty_task_loop_create_event  le-4g7k2  waiting for github"),
    ...toolResult("pretty_task_loop_listen  le-4g7k2  listening"),
    row(
      `  ${accent("●")} ${bold("wake")}  github  ${muted("issue #42 mentions you → loop le-4g7k2 woke · 1 fire")}`,
    ),
    row(),
    ...(await summaryWidgetRows(source, FIXTURE_CLOCK)),
  ]);

  return [promptFrame, toolFrame, resultFrame];
}
