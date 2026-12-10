/**
 * One reader for a scope's whole task list (ticket #73): the panel's page, its
 * other-sessions page and the status line must answer the same thing for the same
 * directory state, including a directory that is not there.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { describe, expect, it } from "vitest";
import type { TaskScope } from "../../src/tasks/base/runtime-state.js";
import { TaskSessions } from "../../src/tasks/base/task-sessions.js";
import { ChainTasks } from "../../src/tasks/chain/chain-tasks.js";
import { LoopTasks } from "../../src/tasks/loop/loop-tasks.js";
import { ProcessTasks } from "../../src/tasks/process/process-tasks.js";
import { readScopeTasks, type ScopeStores } from "../../src/ui/scope-tasks.js";
import { makeTempDir } from "../support/processes.js";

const scope = { cwd: "/tmp/project", sessionId: "session-1" };

describe("reading one scope's tasks", () => {
  it("asks each store once, for the scope it was given", async () => {
    const seen: string[] = [];
    const stores: ScopeStores = {
      processes: {
        listAll: async (asked: TaskScope) => {
          seen.push(`p:${asked.sessionId}`);
          return [];
        },
      } as never,
      loops: {
        list: async (asked: TaskScope) => {
          seen.push(`l:${asked.sessionId}`);
          return [];
        },
      } as never,
      chains: {
        list: async (asked: TaskScope) => {
          seen.push(`c:${asked.sessionId}`);
          return [];
        },
      } as never,
    };

    await readScopeTasks(stores, scope);

    expect(seen.sort()).toEqual(["c:session-1", "l:session-1", "p:session-1"]);
  });

  it("answers empty for every kind when the scope has no directory yet", async () => {
    const directory = await makeTempDir();
    try {
      const sessions = new TaskSessions();
      const processes = new ProcessTasks({ sessions });
      const loops = new LoopTasks({ sessions });
      const chains = new ChainTasks({ sessions, processes: () => processes });

      const read = await readScopeTasks(
        { processes, loops, chains },
        {
          cwd: directory.path,
          sessionId: "never-opened",
        },
      );

      expect(read).toEqual({ processes: [], loops: [], chains: [] });
    } finally {
      await directory.dispose();
    }
  });
});
