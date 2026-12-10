/**
 * Every record one scope holds, read one way (ticket #73). The panel's own page, its
 * other-sessions page and the status line all ask the same question of the same
 * directories, so they ask it here: three hand-written triples drifted apart, and a
 * scope whose directory is missing or unreadable answered differently depending on
 * which surface looked.
 *
 * The stores stay behind this seam; a caller that cannot read one scope (a foreign
 * session being the usual case) handles the rejection the way it always did, and the
 * rows it would have built are simply not there.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import type { TaskScope } from "../tasks/base/runtime-state.js";
import type { ChainTasks, ChainTaskView } from "../tasks/chain/chain-tasks.js";
import type { LoopTasks, LoopTaskView } from "../tasks/loop/loop-tasks.js";
import type { ProcessTasks, ProcessTaskView } from "../tasks/process/process-tasks.js";

/** The three kinds of record one scope keeps, children of each kind included. */
export interface ScopeTasks {
  readonly processes: ProcessTaskView[];
  readonly loops: LoopTaskView[];
  readonly chains: ChainTaskView[];
}

/** Only the listing half of each store: a reader never writes, stops or reruns. */
export interface ScopeStores {
  readonly processes: Pick<ProcessTasks, "listAll">;
  readonly loops: Pick<LoopTasks, "list">;
  readonly chains: Pick<ChainTasks, "list">;
}

/** Read one scope's records: the one place that asks the three stores at all. */
export async function readScopeTasks(stores: ScopeStores, scope: TaskScope): Promise<ScopeTasks> {
  const [processes, loops, chains] = await Promise.all([
    stores.processes.listAll(scope),
    stores.loops.list(scope),
    stores.chains.list(scope),
  ]);
  return { processes, loops, chains };
}
