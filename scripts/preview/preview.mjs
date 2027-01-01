#!/usr/bin/env node
/**
 * Regenerate the README images from the real panel.
 *
 *   npm run preview          # rewrite only the images whose frame text changed
 *   npm run preview -- --all             # rewrite every image
 *   npm run preview -- --only cmd-loop   # rewrite one image, leave the rest alone
 *   PREVIEW_BROWSER=/path/to/chrome npm run preview
 *   PREVIEW_FRAMES=1 npm run preview   # keep one PNG per animation frame
 *
 * The panel comes from `dist/`, so a change in `src/ui/panel/` lands in the
 * images the next time this runs. Scratch HTML and frames go to `.tmp/preview/`.
 */

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import "./pin-environment.mjs";
import { isMain } from "../main-guard.mjs";
import { diffFrameText, formatFrameDiff } from "./frame-diff.mjs";
import { formatFrames, previewParts } from "./frames.mjs";
import { terminalPage } from "./page.mjs";
import { planPreview } from "./preview-plan.mjs";
import { PANEL_COLUMNS } from "./render.mjs";
import { launchBrowser, screenshot, writeGif } from "./shoot.mjs";
import { LEGEND, TOUR } from "./storyboard.mjs";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const DOCS = `${ROOT}docs/`;
const SCRATCH = `${ROOT}.tmp/preview/`;
const GOLDEN = "docs/preview-frames.txt";

/**
 * The frame text this run is measured against: the committed dump at HEAD, not
 * the working-tree copy. That is what makes `preview:check --write` followed by
 * `npm run preview` still render the frames the write just recorded. A missing
 * git baseline falls back to the file if it exists, and to a full render if not.
 */
function readBaseline() {
  try {
    return execFileSync("git", ["show", `HEAD:${GOLDEN}`], {
      cwd: ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    try {
      return readFileSync(`${ROOT}${GOLDEN}`, "utf8");
    } catch {
      return null;
    }
  }
}
const TITLE = "pi — /pretty-task-tasks — ~/work/storefront";
const TRANSCRIPT_TITLE = "pi — transcript — ~/work/storefront";
const EDITOR_TITLE = "pi — above the editor";
/**
 * The tour happens where the capture happened, so its titles name that directory: a
 * still may keep the sample path it always had (its bytes must not move), an animation
 * frame must not claim a directory the record never ran in.
 */
const TOUR_HOME = "~/pi-pretty-task";
const TOUR_TITLE = `pi — /pretty-task-tasks — ${TOUR_HOME}`;
const tourTitle = (frame) => (frame.title ?? TOUR_TITLE).replace("~/work/storefront", TOUR_HOME);

const kb = (path) => Math.round(statSync(path).size / 102.4) / 10;

/**
 * One page, written to the scratch directory. Everything the page can draw is passed
 * straight through: a still passes nothing extra, an animation frame passes the strip
 * it wants (editor or legend) and the keys pressed so far.
 */
function writePage(name, page) {
  const path = `${SCRATCH}${name}.html`;
  // `title: undefined` must not override the default: a still passes `title: shot.title`,
  // which is `undefined` for every panel shot, and `escapeHtml(undefined)` throws. Taken
  // apart rather than spread over a second `title` key, which reads as a duplicate.
  const { title, ...rest } = page;
  writeFileSync(path, terminalPage({ title: title ?? TITLE, ...rest }));
  return path;
}

async function main() {
  mkdirSync(SCRATCH, { recursive: true });
  mkdirSync(DOCS, { recursive: true });

  // One render pass feeds both the text comparison and the images, so the frames
  // the diff names are exactly the frames the browser can draw.
  const { stills, tour: walk } = await previewParts();
  const stillLines = new Map(stills.map((frame) => [frame.label, frame.lines]));
  const linesOf = (label) => {
    const lines = stillLines.get(label);
    if (lines === undefined) throw new Error(`preview renders no frame named ${label}`);
    return lines;
  };

  // One image per class of page: the list is not the only thing the panel can show,
  // and a reader deciding whether to install it needs to see a chain and a loop too.
  // The card is a transcript entry, so it gets its own image: the panel shots can
  // never show it, and it is the only surface a detached command leaves behind.
  // The other two transcript surfaces: the three notice cards, and the line the
  // widget draws above the editor while the panel is closed.
  const shots = [
    { label: "list", lines: linesOf("list"), out: "preview.png" },
    { label: "iteration", lines: linesOf("iteration"), out: "preview-iteration.png" },
    { label: "tail", lines: linesOf("tail"), out: "preview-tail.png" },
    { label: "chain", lines: linesOf("chain"), out: "preview-chain.png" },
    { label: "cmd-loop", lines: linesOf("cmd-loop"), out: "preview-cmdloop.png" },
    {
      label: "event-loop",
      lines: linesOf("event-loop"),
      out: "preview-eventloop.png",
    },
    { label: "failed", lines: linesOf("failed"), out: "preview-failed.png" },
    { label: "search", lines: linesOf("search"), out: "preview-search.png" },
    { label: "settings", lines: linesOf("settings"), out: "preview-settings.png" },
    {
      label: "detach",
      lines: linesOf("detach-card"),
      out: "preview-detach.png",
      frame: "detach-card",
      title: TRANSCRIPT_TITLE,
    },
    {
      label: "cards",
      lines: linesOf("cards"),
      out: "preview-cards.png",
      title: TRANSCRIPT_TITLE,
    },
    {
      label: "status",
      lines: linesOf("status"),
      out: "preview-status.png",
      title: EDITOR_TITLE,
    },
  ];

  // `--only <label>` writes one image and leaves every other file alone: a re-run
  // otherwise rewrites all twelve, and the rasteriser moves a few hundred bytes on
  // images nothing changed — noise in the diff, and clearing it with `git checkout --`
  // can throw away a real change sitting beside it. The default narrows that to the
  // frames whose text moved; `--all` restores the old full render.
  const onlyIndex = process.argv.indexOf("--only");
  const only = onlyIndex === -1 ? undefined : process.argv[onlyIndex + 1];
  const all = process.argv.includes("--all");
  const baseline = all || only !== undefined ? null : readBaseline();
  const currentText = formatFrames([...stills, ...walk]);
  const diff = baseline === null ? null : diffFrameText(baseline, currentText);
  const missing = new Set(
    [...shots.map((shot) => shot.out), "preview.gif"].filter((out) => !existsSync(`${DOCS}${out}`)),
  );
  const plan = planPreview({
    shots,
    tourLabels: walk.map((frame) => frame.label),
    diff,
    only,
    all,
    missing,
  });

  // `--only preview.gif` names the animation and therefore no image at all, which is
  // the documented way to re-render just the clip: only a name that matches nothing
  // anywhere is an error.
  if (only !== undefined && plan.shots.length === 0 && !plan.gif) {
    throw new Error(
      `no image named ${only}: one of ${shots.map((shot) => shot.label).join(", ")}, preview.gif`,
    );
  }

  if (diff !== null) console.log(formatFrameDiff(diff));
  if (plan.shots.length === 0 && !plan.gif) {
    console.log("no preview image rewritten.");
    return;
  }

  const wrote = [];
  const browser = await launchBrowser(chromium);
  try {
    for (const shot of plan.shots) {
      await screenshot(browser, {
        htmlPath: writePage(shot.label, { lines: shot.lines, title: shot.title }),
        outPath: `${DOCS}${shot.out}`,
        scale: 2,
      });
      wrote.push(shot.out);
    }

    if (plan.gif) {
      const frames = [];
      // Every animation frame is padded to the same height so the window keeps its size.
      // One spare row: a `<pre>` whose text ends with a newline renders one line box fewer
      // than it has blank rows, and the one frame that fills the height exactly would then
      // be 19 px taller than the rest — the encoder sizes the canvas from the first frame,
      // so that frame would be clipped.
      const rows = Math.max(...walk.map((frame) => frame.lines.length)) + 1;
      // The keys pressed so far, in order: every frame carries the whole sequence, so a
      // reader can see where they are without rewinding. A frame with no key adds nothing.
      const pressed = [];
      for (const [index, frame] of walk.entries()) {
        const step = TOUR[index];
        // The badge is the key `TOUR` says reaches this frame; if the renderer pressed
        // a different one, the image would teach a key nobody pressed.
        if (step === undefined || frame.badge !== step.key) {
          throw new Error(
            `frame ${frame.label} answers to ${JSON.stringify(frame.badge)}, TOUR says ${JSON.stringify(step?.key)}`,
          );
        }
        if (frame.badge !== "") pressed.push(frame.badge);
        const name = `walk-${String(index).padStart(2, "0")}`;
        const png = `${SCRATCH}${name}.png`;
        await screenshot(browser, {
          htmlPath: writePage(name, {
            lines: frame.lines,
            rows,
            title: tourTitle(frame),
            // Every frame carries its subtitle; a session frame also carries the editor it
            // happened in; a panel frame carries the legend. The strip stays four rows either way.
            caption: step.topic,
            ...(frame.editor === undefined ? { legend: LEGEND } : { editor: frame.editor }),
            columns: PANEL_COLUMNS,
            badge: frame.badge,
            hud: pressed,
          }),
          outPath: png,
          scale: 1,
        });
        frames.push({ label: frame.label, data: readFileSync(png) });
        // `PREVIEW_FRAMES=1` keeps them: one frame is far easier to look at as a PNG
        // than inside a looping GIF.
        if (process.env.PREVIEW_FRAMES !== "1") rmSync(png);
      }
      const gif = `${SCRATCH}preview.gif`;
      // Each frame holds for the time `TOUR` gives it: a keypress stays on screen
      // longer than a tab change, and the last frame holds longest so a reader entering
      // mid-loop catches the end state.
      const delays = walk.map((frame) => frame.ms);
      writeFileSync(gif, writeGif({ frames, delays }));
      // Windows keeps a file open in a viewer, a lock a plain overwrite cannot beat.
      try {
        writeFileSync(`${DOCS}preview.gif`, readFileSync(gif));
        rmSync(gif);
        wrote.push("preview.gif");
      } catch (error) {
        if (error?.code !== "EBUSY" && error?.code !== "EPERM") throw error;
        console.log(
          `docs/preview.gif is open in another program — close it and re-run, or copy ${gif} into docs/`,
        );
      }
    }

    for (const name of wrote) console.log(`${name}  ${String(kb(`${DOCS}${name}`))} KB`);
    if (plan.gif) for (const frame of walk) console.log(`  frame ${frame.label}`);
  } finally {
    await browser.close();
  }
}

// Rendering is what this file does when it is run, not when it is imported: one stray
// `import()` of this module rewrote twelve committed images.
if (isMain(import.meta.url)) await main();
