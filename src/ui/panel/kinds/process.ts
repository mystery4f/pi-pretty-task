/**
 * The process page: a command's numbers in the row, its exit code in the head, and
 * the output tail its detail follows.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { visibleWidth } from "@earendil-works/pi-tui";
import { formatAge, formatBytes, formatDuration } from "../../../tasks/base/format.js";
import { tailDetailInput } from "../actions.js";
import type { TaskKindPage } from "../kind.js";
import { readTail } from "../reader.js";
import { renderProcessDetail } from "../render-process.js";

export const processPage: TaskKindPage = {
  kind: "process",
  tab: "processes",
  word: "proc",
  isRoot: (task) => task.kind === "process" && task.parentId === undefined,
  exit: (task) =>
    task.kind === "process" && task.exitCode !== undefined ? `exit ${String(task.exitCode)}` : "",
  badges: () => [],
  numbers: (row, now, room) => {
    if (row.task.kind !== "process") return "";
    // The numbers give way in the order they matter: the age first, then the size,
    // and the runtime last, so a narrow terminal still says how long it ran. The
    // row is never wrapped and never pushed past its border (ADR-0015).
    const elapsed = formatDuration(row.elapsedMs);
    const size = formatBytes(row.outputBytes);
    const age = ` · ${formatAge(Math.max(0, now - row.task.updatedAt))} ago`;
    const candidates = [`${elapsed} ${size}${age}`, `${elapsed} ${size}`, elapsed];
    return candidates.find((candidate) => visibleWidth(candidate) <= room) ?? "";
  },
  namePrinted: () => true,
  searchWords: (task) =>
    task.kind === "process" ? [{ field: "command", text: task.command }] : [],
  read: async (panel) => {
    // Only the tail the reader follows is re-read: a frozen scroll stays where it was put.
    if (!panel.following) return;
    await readTail(panel);
  },
  input: tailDetailInput,
  render: renderProcessDetail,
};
