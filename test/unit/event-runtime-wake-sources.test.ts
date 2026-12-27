/**
 * Event runtime's panel listing: discovered sources without their handles, plus
 * live listeners after presence cleanup drops records whose process is gone.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import type { WakeSourcesSnapshot } from "../../src/sources/index.js";
import {
  readWakePresence,
  wakePresenceDirectory,
  wakePresencePath,
  writeWakePresence,
} from "../../src/sources/presence.js";
import { EventRuntime } from "../../src/tasks/loop/event-runtime.js";
import type { LoopTasks } from "../../src/tasks/loop/loop-tasks.js";
import type { WakeDesk } from "../../src/tasks/loop/wake-desk.js";
import { makeTempDir } from "../support/processes.js";

describe("EventRuntime.wakeSources", () => {
  it("lists sources and drops dead listeners through the liveness cleanup", async () => {
    const temp = await makeTempDir();
    try {
      const snapshot = {
        entries: [
          {
            id: "presence",
            layer: "user",
            file: "/home/me/.pi/sources/presence.mjs",
            status: "loaded",
            describe: "tab presence",
            handle: { watch: () => undefined },
          },
          {
            layer: "project",
            file: "/work/.pi/sources/browser.mjs",
            status: "pending",
            reason: "untrusted source",
            code: "trust-required",
          },
        ],
        loaded: [],
        pending: [],
        skipped: [],
      } as unknown as WakeSourcesSnapshot;
      const runtime = new EventRuntime({
        loops: { list: async () => [] } as unknown as LoopTasks,
        wakes: {} as WakeDesk,
        agentDir: temp.path,
        loadSources: async () => snapshot,
      });
      await mkdir(wakePresenceDirectory(temp.path), { recursive: true });
      await writeWakePresence(temp.path, {
        sessionId: "live-session",
        pid: process.pid,
        sourceId: "presence",
      });
      await writeWakePresence(temp.path, {
        sessionId: "dead-session",
        pid: 2_147_483_647,
        sourceId: "presence",
      });

      const state = await runtime.wakeSources({ cwd: "/work", sessionId: "live-session" });

      expect(state.sources).toEqual([
        {
          id: "presence",
          layer: "user",
          file: "/home/me/.pi/sources/presence.mjs",
          status: "loaded",
          describe: "tab presence",
        },
        {
          layer: "project",
          file: "/work/.pi/sources/browser.mjs",
          status: "pending",
          code: "trust-required",
          reason: "untrusted source",
        },
      ]);
      expect(state.sources.some((source) => "handle" in source)).toBe(false);
      expect(state.listeners).toEqual([
        { sessionId: "live-session", pid: process.pid, sourceId: "presence" },
      ]);
      expect(existsSync(wakePresencePath(temp.path, "presence", "dead-session"))).toBe(false);
      expect(await readWakePresence(temp.path)).toHaveLength(1);
    } finally {
      await temp.dispose();
    }
  });
});
