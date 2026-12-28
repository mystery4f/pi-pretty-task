/**
 * ADR-0063 sidecar history store: atomic per-source files, rolling 500-entry
 * eviction, restart persistence, corrupt-file tolerance and pending resolution.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  safeSourceSegment,
  WAKE_HISTORY_LIMIT,
  type WakeHistoryEntry,
  WakeHistoryStore,
  wakeHistoryPath,
} from "../../src/sources/index.js";
import { makeTempDir } from "../support/processes.js";

const cleanup: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanup.length > 0) await cleanup.pop()?.();
});

function entry(at: number, key: string, loopId = "loop1"): WakeHistoryEntry {
  return { at, source: "presence", key, outcomes: [{ loopId, outcome: "woke" }] };
}

describe("WakeHistoryStore", () => {
  it("persists newest 500 entries per source across a restart without payloads", async () => {
    const temp = await makeTempDir();
    cleanup.push(temp.dispose);
    const store = new WakeHistoryStore(temp.path);
    for (let index = 0; index < WAKE_HISTORY_LIMIT + 5; index += 1) {
      store.append("presence", [entry(index, `k${String(index)}`)]);
    }

    const entries = await store.read("presence");
    expect(entries).toHaveLength(WAKE_HISTORY_LIMIT);
    expect(entries[0]?.key).toBe("k5");
    expect(entries.at(-1)?.key).toBe(`k${String(WAKE_HISTORY_LIMIT + 4)}`);

    const restarted = new WakeHistoryStore(temp.path);
    expect(await restarted.read("presence")).toHaveLength(WAKE_HISTORY_LIMIT);
    const raw = await readFile(wakeHistoryPath(temp.path, "presence"), "utf8");
    expect(raw).not.toContain("payload");
    expect(Object.keys(JSON.parse(raw) as object)).toEqual(["version", "source", "entries"]);
  });

  it("keeps distinct source files even when source ids contain path separators", async () => {
    const temp = await makeTempDir();
    cleanup.push(temp.dispose);
    const store = new WakeHistoryStore(temp.path);
    store.append("a/b", [{ ...entry(1, "one"), source: "a/b" }]);
    store.append("a_b", [{ ...entry(2, "two"), source: "a_b" }]);

    expect(await store.read("a/b")).toEqual([{ ...entry(1, "one"), source: "a/b" }]);
    expect(await store.read("a_b")).toEqual([{ ...entry(2, "two"), source: "a_b" }]);
    expect(safeSourceSegment("a/b")).not.toBe(safeSourceSegment("a_b"));
    expect(await readFile(wakeHistoryPath(temp.path, "a/b"), "utf8")).toContain("a/b");
  });

  it("ignores a corrupt or mismatched history file as empty history", async () => {
    const temp = await makeTempDir();
    cleanup.push(temp.dispose);
    const path = wakeHistoryPath(temp.path, "presence");
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, "{not json");
    const store = new WakeHistoryStore(temp.path);
    expect(await store.read("presence")).toEqual([]);

    await writeFile(path, JSON.stringify({ version: 99, source: "presence", entries: [] }));
    expect(await store.read("presence")).toEqual([]);

    await writeFile(
      path,
      JSON.stringify({
        version: 1,
        source: "other",
        entries: [entry(1, "k1")],
      }),
    );
    expect(await store.read("presence")).toEqual([]);

    await writeFile(
      path,
      JSON.stringify({
        version: 1,
        source: "presence",
        entries: [
          { at: 1, source: "presence", key: "bad", outcomes: [{ loopId: "l", outcome: "bogus" }] },
        ],
      }),
    );
    expect(await store.read("presence")).toEqual([]);
  });

  it("resolves the newest matching pending entry to woke or merged", async () => {
    const temp = await makeTempDir();
    cleanup.push(temp.dispose);
    const store = new WakeHistoryStore(temp.path);
    store.append("presence", [
      { ...entry(1, "k1", "loop1"), outcomes: [{ loopId: "loop1", outcome: "pending" }] },
      { ...entry(2, "k1", "loop1"), outcomes: [{ loopId: "loop1", outcome: "pending" }] },
      { ...entry(3, "k2", "loop2"), outcomes: [{ loopId: "loop2", outcome: "pending" }] },
    ]);
    store.markPending("presence", "loop1", ["k1"], "woke");
    store.markPending("presence", "loop2", ["k2"], "merged");

    const entries = await store.read("presence");
    expect(entries[0]?.outcomes).toEqual([{ loopId: "loop1", outcome: "pending" }]);
    expect(entries[1]?.outcomes).toEqual([{ loopId: "loop1", outcome: "woke" }]);
    expect(entries[2]?.outcomes).toEqual([{ loopId: "loop2", outcome: "merged" }]);
  });
});
