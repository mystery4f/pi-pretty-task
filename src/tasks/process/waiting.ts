/**
 * What counts as waiting, counted once (ticket #71). The release key, the panel's
 * hint above its keys and anything else that asks "is pi waiting" read this module
 * instead of adding up kinds of their own: three hand-copied counts is how one
 * surface came to know a kind the other never showed.
 *
 * The counts are here; the sentence the panel draws from them is too, because the
 * words belong to the release policy — the key's name, and which kinds it serves —
 * not to the panel that happens to print them. Adding a kind to {@link WaitingCounts}
 * is an edit in this file, and every caller fails to compile until it supplies it.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import type { ForegroundRunner } from "./foreground.js";
import type { ProcessTasks } from "./process-tasks.js";

/** One member per kind of waiting call the release key can let go; none is implied. */
export interface WaitingCounts {
  /** Commands pi is still waiting on that never became tasks (ADR-0020). */
  readonly foreground: number;
  /** `wait: true` calls holding a turn (ADR-0025). */
  readonly blocked: number;
  /** `pretty_task_bg_wait` calls waiting for an earlier task (ADR-0020). */
  readonly wait: number;
}

/** The three counts as they stand right now. */
export function countWaiting(
  foreground: Pick<ForegroundRunner, "live">,
  tasks: Pick<ProcessTasks, "blockedCount" | "waitCount">,
): WaitingCounts {
  return {
    foreground: foreground.live().length,
    blocked: tasks.blockedCount(),
    wait: tasks.waitCount(),
  };
}

/** "How many calls are waiting", derived; no surface adds the kinds up itself. */
export function waitingTotal(counts: WaitingCounts): number {
  return counts.foreground + counts.blocked + counts.wait;
}

/**
 * The line above the panel's keys when something is waiting, or undefined for zero:
 * the panel never draws an empty hint. `releaseLabel` is the key this load bound,
 * spelled for a person: a hint that named the package default would send a reader
 * pressing a key nothing listens for (ADR-0037).
 */
export function waitingHint(counts: WaitingCounts, releaseLabel: string): string | undefined {
  const parts: string[] = [];
  if (counts.foreground > 0) {
    parts.push(
      counts.foreground === 1
        ? "1 command in front"
        : `${String(counts.foreground)} commands in front`,
    );
  }
  if (counts.blocked > 0) {
    parts.push(counts.blocked === 1 ? "1 blocked call" : `${String(counts.blocked)} blocked calls`);
  }
  if (counts.wait > 0) {
    parts.push(counts.wait === 1 ? "1 running wait" : `${String(counts.wait)} running waits`);
  }
  const first = parts[0];
  if (first === undefined) return undefined;
  // A foreground run is not a task yet and a blocked call is: the wording keeps that
  // difference visible while the key count stays one number (ADR-0025).
  if (counts.blocked === 0 && counts.wait === 0) {
    return `↪ ${first} · ${releaseLabel} moves it to the background`;
  }
  if (waitingTotal(counts) === 1) return `↪ ${first} · ${releaseLabel} lets it go`;
  return `↪ ${parts.join(", ")} · ${releaseLabel} lets one go`;
}
