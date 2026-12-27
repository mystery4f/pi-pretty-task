/**
 * The per-event-loop dedupe ring: pure in-memory logic and its JSON round-trip.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { describe, expect, it } from "vitest";

import {
  normalizeWakeEvent,
  sanitizeWakeKey,
  validateZeroImportSource,
  WAKE_DEDUPE_LIMIT,
  WakeDedupeRing,
  type WakeEvent,
} from "../../src/sources/index.js";

describe("WakeDedupeRing", () => {
  it("accepts a key once, drops duplicates, and evicts the oldest past 200 keys", () => {
    const ring = new WakeDedupeRing();
    expect(WAKE_DEDUPE_LIMIT).toBe(200);
    expect(ring.accept("a")).toBe(true);
    expect(ring.accept("a")).toBe(false);
    expect(ring.size).toBe(1);
    for (let index = 1; index < 200; index += 1) {
      expect(ring.accept(`k${index}`)).toBe(true);
    }
    expect(ring.size).toBe(200);
    expect(ring.has("a")).toBe(true);
    expect(ring.accept("k200")).toBe(true);
    expect(ring.size).toBe(200);
    expect(ring.has("a")).toBe(false);
    expect(ring.accept("a")).toBe(true);
    expect(ring.has("k1")).toBe(false);
  });

  it("round-trips through JSON and tolerates a bad or oversized snapshot", () => {
    const ring = new WakeDedupeRing(["first", "second", "third"]);
    const restored = WakeDedupeRing.fromJSON(JSON.parse(JSON.stringify(ring.serialize())));
    expect(restored.keysSnapshot()).toEqual(["first", "second", "third"]);
    expect(restored.accept("second")).toBe(false);
    expect(restored.accept("fourth")).toBe(true);

    expect(WakeDedupeRing.fromJSON("nonsense").keysSnapshot()).toEqual([]);
    expect(WakeDedupeRing.fromJSON(["ok", 42, "", "ok"]).keysSnapshot()).toEqual(["ok"]);
    const oversized = WakeDedupeRing.fromJSON(
      Array.from({ length: 250 }, (_, index) => `k${index}`),
    );
    expect(oversized.size).toBe(200);
    expect(oversized.has("k0")).toBe(false);
    expect(oversized.has("k249")).toBe(true);
  });

  it("clears and handles a custom limit", () => {
    const ring = new WakeDedupeRing([], 3);
    for (const key of ["a", "b", "c", "d"]) ring.accept(key);
    expect(ring.keysSnapshot()).toEqual(["b", "c", "d"]);
    ring.clear();
    expect(ring.size).toBe(0);
    expect(ring.accept("a")).toBe(true);
  });
});

describe("wake event pure helpers", () => {
  it("sanitizes keys: control characters and newlines removed, 128-character cap", () => {
    expect(sanitizeWakeKey("  a\nb\tc\u0007\u007f  ")).toBe("abc");
    expect(sanitizeWakeKey("   ")).toBeUndefined();
    expect(sanitizeWakeKey(42)).toBeUndefined();
    const long = "x".repeat(200);
    expect(sanitizeWakeKey(long)?.length).toBe(128);
    const emoji = "😀".repeat(200);
    expect(Array.from(sanitizeWakeKey(emoji) ?? "").length).toBe(128);
  });

  it("normalizes events and drops invalid keys or timestamps", () => {
    const event: WakeEvent | undefined = normalizeWakeEvent({ key: "hello" }, 1000);
    expect(event).toEqual({ key: "hello", at: 1000 });
    expect(normalizeWakeEvent({ key: "hello", at: 5 }, 1000)).toEqual({ key: "hello", at: 5 });
    expect(normalizeWakeEvent({ key: "hello", at: Number.NaN }, 1000)).toBeUndefined();
    expect(normalizeWakeEvent({ key: "\n" }, 1000)).toBeUndefined();
    expect(normalizeWakeEvent(null, 1000)).toBeUndefined();
  });

  it("detects imports and re-exports but ignores comments and strings", () => {
    expect(validateZeroImportSource("export default () => ({});\n")).toBeUndefined();
    expect(
      validateZeroImportSource('// import fs from "node:fs"\nconst s = "import x from y";\n'),
    ).toBeUndefined();
    expect(
      validateZeroImportSource('import fs from "node:fs";\nexport default () => ({});'),
    ).toMatch(/zero-import/);
    expect(validateZeroImportSource("const fs = require('fs');")).toMatch(/require/);
    expect(validateZeroImportSource('export { x } from "./x.js";')).toMatch(/export-from/);
  });
});
