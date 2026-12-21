/**
 * The chain page: a queue's place in the row, the steps it names there, and the
 * detail that expands them.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { visibleWidth } from "@earendil-works/pi-tui";
import { formatAge, formatDuration } from "../../../tasks/base/format.js";
import { tailDetailInput } from "../actions.js";
import type { SearchWord, StepWord, TaskKindPage } from "../kind.js";
import { renderChainDetail } from "../render-chain.js";

/** A chain has no command of its own: its row shows the step names it queues, so
 *  those are words the reader can see and search for (ADR-0012). */
function stepWord(step: StepWord): SearchWord {
  return { field: "step", text: step.name };
}

export const chainPage: TaskKindPage = {
  kind: "chain",
  tab: "chains",
  word: "chn",
  // Only a process has children, so a chain is a root by construction.
  isRoot: () => true,
  exit: () => "",
  badges: () => [],
  numbers: (row, now, room) => {
    if (row.task.kind !== "chain") return "";
    // A chain reports its place in the queue: the step it is on, and how many it holds.
    // The steps' own bytes and exit codes read on the step lines of its detail.
    const elapsed = formatDuration(row.elapsedMs);
    const age = ` · ${formatAge(Math.max(0, now - row.task.updatedAt))} ago`;
    const at = Math.min(row.task.cursor + 1, row.task.steps.length);
    const place = `${String(at)}/${String(row.task.steps.length)}`;
    // The elapsed time and the queue's place outrank the age, which goes first on a
    // narrow row, so a chain still says where it is when the numbers must give way.
    const candidates = [`${elapsed} · ${place}${age}`, `${elapsed} · ${place}`, place, elapsed];
    return candidates.find((candidate) => visibleWidth(candidate) <= room) ?? "";
  },
  // A chain with a queue spends its name column on the steps, so its own name is
  // no longer a word the row prints.
  namePrinted: (task) => task.kind !== "chain" || task.steps.length === 0,
  searchWords: (task, steps) => (task.kind === "chain" ? steps.map(stepWord) : []),
  // A chain detail shows step lines instead of a tail, and answers the tail keys.
  input: tailDetailInput,
  render: renderChainDetail,
};
