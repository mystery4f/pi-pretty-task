/**
 * What the panel knows about one kind, as one answer sheet: the page its rows
 * belong to, the words and numbers a row adds, and the detail page it opens. A new
 * kind is one module under `kinds/` plus one row in `kinds.ts`.
 *
 * Types only — the table that fills them lives in `kinds.ts` — so a per-kind module
 * can import this file without importing the table it is itself a row of.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { Task, TaskKind } from "../../tasks/base/task.js";
import type { PanelTab, PanelTaskView } from "./model.js";
import type { TasksPanel } from "./tasks-panel.js";
import type { PanelHost, PanelView } from "./view.js";

/** The short word a row prints for its kind, and the word a search may type. */
export type KindWord = "proc" | "llm" | "cmd" | "chn" | "evt";

/** A word the kind answers to in a search, beyond its name, id, status and kind. */
export interface SearchWord {
  readonly field: "step" | "command" | "prompt";
  readonly text: string;
}

/** One of a chain's steps: the queue prints these names in place of its own. */
export interface StepWord {
  readonly name: string;
  readonly index: number;
}

export interface TaskKindPage {
  /** The kind this sheet answers for; the table is keyed by it. */
  readonly kind: TaskKind;
  /** The page this kind's roots appear on (ADR-0012). */
  readonly tab: PanelTab;
  readonly word: KindWord;
  /** True for a row of its page: a record with a parent belongs to that parent (ADR-0014). */
  isRoot(task: Task): boolean;
  /** The exit column: a process has a code, a command loop its newest fire's, the rest none. */
  exit(task: Task): string;
  /** Marks riding beside the status word: a raised signal, a refusing gate. */
  badges(task: Task): readonly string[];
  /** The right-hand numbers, giving way in this kind's own order (ADR-0010, ADR-0015). */
  numbers(row: PanelTaskView, now: number, room: number): string;
  /** Whether the row prints the task's own name; a chain with steps spends that column on them. */
  namePrinted(task: Task): boolean;
  /** Extra words a search may match; `steps` is what the queue is showing right now. */
  searchWords(task: Task, steps: readonly StepWord[]): readonly SearchWord[];
  /** The newest fire its detail opens on; a kind without fires leaves this out. */
  newestFire?(task: Task): number | undefined;
  /** What the detail reads before drawing it; a kind that reads nothing leaves this out. */
  read?(panel: PanelHost): Promise<void>;
  /** The keys its detail page answers, once the panel has routed every mode. */
  input(panel: TasksPanel, data: string): void;
  /** The keys of its own sub-page, when the kind has one under its detail. */
  iterationInput?(panel: TasksPanel, data: string): void;
  /** The detail body for the open row, at the width the panel has. */
  render(panel: PanelView, row: PanelTaskView, width: number): string[];
}
