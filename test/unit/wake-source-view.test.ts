/**
 * The shared source read model attaches this session's watch backend to the
 * matching instance row and prints it as a `watch:` line (ADR-0067), so a bus
 * subscribe that fell back to a local watch is visible instead of silent.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { describe, expect, it } from "vitest";
import type { EventRuntime } from "../../src/tasks/loop/event-runtime.js";
import type { LoopTasks } from "../../src/tasks/loop/loop-tasks.js";
import type { PanelWakeSource } from "../../src/ui/panel/model.js";
import { formatWakeSourceDetail, readWakeSourceView } from "../../src/ui/wake-source-view.js";

function eventsWith(state: {
  readonly sources: readonly Record<string, unknown>[];
  readonly listeners: readonly Record<string, unknown>[];
  readonly watches: readonly Record<string, unknown>[];
}): EventRuntime {
  return { wakeSources: async () => state } as unknown as EventRuntime;
}

const loops = { list: async () => [] } as unknown as LoopTasks;
const scope = { cwd: "/work", sessionId: "s1" };

describe("readWakeSourceView watch backend", () => {
  it("attaches bus and local watches to their instance rows", async () => {
    const view = await readWakeSourceView(
      eventsWith({
        sources: [
          { id: "mail", layer: "user", file: "/sources/mail.ts", status: "loaded" },
          { id: "chat", layer: "user", file: "/sources/chat.ts", status: "loaded" },
        ],
        listeners: [],
        watches: [
          { sourceId: "mail", mode: "local", reason: "Named export 'trim' not found" },
          { sourceId: "chat", mode: "bus" },
        ],
      }),
      loops,
      scope,
    );

    expect(view.sources.map((source) => [source.id, source.watch])).toEqual([
      ["mail", { mode: "local", reason: "Named export 'trim' not found" }],
      ["chat", { mode: "bus" }],
    ]);
  });

  it("matches a watch to the params instance that has a listener", async () => {
    const params = { box: "in" };
    const view = await readWakeSourceView(
      eventsWith({
        sources: [{ id: "mail", layer: "user", file: "/sources/mail.ts", status: "loaded" }],
        listeners: [{ sourceId: "mail", sessionId: "s2", params }],
        watches: [{ sourceId: "mail", canonicalParams: '{"box":"in"}', mode: "bus" }],
      }),
      loops,
      scope,
    );

    expect(view.sources).toHaveLength(1);
    expect(view.sources[0]?.params).toEqual(params);
    expect(view.sources[0]?.watch).toEqual({ mode: "bus" });
  });
});

function source(overrides: Partial<PanelWakeSource>): PanelWakeSource {
  return {
    id: "mail",
    sourceId: "mail",
    file: "/sources/mail.ts",
    layer: "user",
    state: "found",
    exclusive: false,
    listeners: [],
    ...overrides,
  };
}

describe("formatWakeSourceDetail watch line", () => {
  it("prints the backend and the fallback reason right after listeners", () => {
    const local = formatWakeSourceDetail(
      source({ watch: { mode: "local", reason: "Named export 'trim' not found" } }),
      "s1",
      0,
    );
    const listenersIndex = local.findIndex((line) => line.startsWith("listeners:"));
    expect(local[listenersIndex + 1]).toBe("watch: local (Named export 'trim' not found)");

    const bus = formatWakeSourceDetail(source({ watch: { mode: "bus" } }), "s1", 0);
    expect(bus).toContain("watch: bus");

    const absent = formatWakeSourceDetail(source({}), "s1", 0);
    expect(absent.some((line) => line.startsWith("watch:"))).toBe(false);
  });
});
