/**
 * Source autostart declaration (ADR-0070): strict parsing of the
 * `<stem>.autostart.json` sidecar, evaluation of its `when` clause, the
 * `eventLoopKind.decode` of the new `autoStartFile` field and the shape of the
 * `wake_sources` `autostart` listing value.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { join, resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";

import {
  AUTOSTART_CONDITION_TIMEOUT_MS,
  autostartPathExists,
  autostartStatus,
  evaluateAutostartCondition,
  evaluateAutostartWhen,
  parseWakeAutostartConfig,
  type WakeAutostartCondition,
  wakeAutostartConfigPath,
} from "../../src/sources/index.js";
import { eventLoopKind } from "../../src/tasks/loop/kind.js";

const FILE = "/sources/job.autostart.json";

describe("wakeAutostartConfigPath", () => {
  it("derives the sidecar path for .ts sources only", () => {
    expect(wakeAutostartConfigPath("/sources/job.ts")).toBe("/sources/job.autostart.json");
    expect(wakeAutostartConfigPath("/sources/job.autostart.json")).toBeUndefined();
    expect(wakeAutostartConfigPath("/sources/job.js")).toBeUndefined();
  });
});

describe("parseWakeAutostartConfig", () => {
  it("parses a minimal declaration, an absent `when` and a BOM-prefixed file", () => {
    const minimal = parseWakeAutostartConfig('{"loop":{"prompt":"go"}}', FILE);
    expect(minimal.ok).toBe(true);
    if (!minimal.ok || minimal.declaration === undefined) throw new Error("expected declaration");
    expect(minimal.declaration.file).toBe(FILE);
    expect(minimal.declaration.when).toBeUndefined();
    expect(minimal.declaration.loop).toEqual({ prompt: "go" });

    const bom = parseWakeAutostartConfig('\uFEFF{"loop":{"prompt":"go"}}', FILE);
    expect(bom.ok).toBe(true);
  });

  it("parses a full declaration with when, name, params, guard, maxFires and expiresIn", () => {
    const full = parseWakeAutostartConfig(
      JSON.stringify({
        when: { env: "MY_FLAG", path: ".git" },
        loop: {
          prompt: "summarize",
          name: "watch-dir",
          params: { b: 2, a: { z: 1, y: 2 } },
          guard: { path: ".tmp/ready" },
          maxFires: 10,
          expiresIn: "24h",
        },
      }),
      FILE,
    );
    expect(full.ok).toBe(true);
    if (!full.ok || full.declaration === undefined) throw new Error("expected declaration");
    expect(full.declaration.when).toEqual({ env: "MY_FLAG", path: ".git" });
    expect(full.declaration.loop.prompt).toBe("summarize");
    expect(full.declaration.loop.name).toBe("watch-dir");
    expect(full.declaration.loop.params).toEqual({ a: { y: 2, z: 1 }, b: 2 });
    expect(full.declaration.loop.guard).toEqual({ path: ".tmp/ready" });
    expect(full.declaration.loop.maxFires).toBe(10);
    expect(full.declaration.loop.expiresIn).toBe("24h");
  });

  it("refuses invalid JSON, non-objects, unknown keys at every level and bad field types", () => {
    const invalid: string[] = [
      "not json",
      "[]",
      "null",
      '{"loop":{"prompt":"go"},"extra":1}',
      '{"when":{"cwd":"x"},"loop":{"prompt":"go"}}',
      '{"when":{"env":1},"loop":{"prompt":"go"}}',
      '{"when":{"path":2},"loop":{"prompt":"go"}}',
      '{"when":{},"loop":{"prompt":"go"},"?" : 1}',
      '{"loop":{}}',
      '{"loop":{"prompt":""}}',
      '{"loop":{"prompt":"   "}}',
      '{"loop":{"prompt":"go","schedule":"10s"}}',
      '{"loop":{"prompt":"go","source":"x"}}',
      '{"loop":{"prompt":"go","command":"ls"}}',
      '{"loop":{"prompt":"go","listen":true}}',
      '{"loop":{"prompt":"go","name":2}}',
      '{"loop":{"prompt":"go","params":[]}}',
      '{"loop":{"prompt":"go","guard":"x"}}',
      '{"loop":{"prompt":"go","maxFires":0}}',
      '{"loop":{"prompt":"go","expiresIn":5}}',
    ];
    for (const text of invalid) {
      const result = parseWakeAutostartConfig(text, FILE);
      expect(result.ok, text).toBe(false);
      if (result.ok) throw new Error(`expected failure for ${text}`);
      expect(result.reason).toContain(FILE);
    }
  });

  it("refuses an oversized loop.params object", () => {
    const oversized = parseWakeAutostartConfig(
      JSON.stringify({ loop: { prompt: "go", params: { a: "x".repeat(4097) } } }),
      FILE,
    );
    expect(oversized.ok).toBe(false);
    if (oversized.ok) throw new Error("expected failure");
    expect(oversized.reason).toContain("4096");
  });
});

describe("evaluateAutostartCondition", () => {
  const dir = "/work/session";
  const makeCtx = (env: Record<string, string | undefined>, present: string[]) => ({
    env,
    dir,
    exists: async (path: string) => present.includes(path),
  });

  it("treats an absent clause as always true and requires both predicates when both are set", async () => {
    expect(await evaluateAutostartCondition(undefined, makeCtx({}, []))).toBe(true);

    const both: WakeAutostartCondition = { env: "FLAG", path: ".git" };
    expect(
      await evaluateAutostartCondition(both, makeCtx({ FLAG: "on" }, [resolve(dir, ".git")])),
    ).toBe(true);
    // env true, path absent → false
    expect(await evaluateAutostartCondition(both, makeCtx({ FLAG: "on" }, []))).toBe(false);
    // env absent, path present → false
    expect(await evaluateAutostartCondition(both, makeCtx({}, [resolve(dir, ".git")]))).toBe(false);
  });

  it("checks env presence as non-empty and resolves a relative path against the session dir", async () => {
    expect(await evaluateAutostartCondition({ env: "FLAG" }, makeCtx({ FLAG: "1" }, []))).toBe(
      true,
    );
    expect(await evaluateAutostartCondition({ env: "FLAG" }, makeCtx({}, []))).toBe(false);
    expect(await evaluateAutostartCondition({ env: "FLAG" }, makeCtx({ FLAG: "" }, []))).toBe(
      false,
    );

    const absolute = join("/elsewhere", "flag");
    expect(
      await evaluateAutostartCondition({ path: ".git" }, makeCtx({}, [resolve(dir, ".git")])),
    ).toBe(true);
    expect(await evaluateAutostartCondition({ path: ".git" }, makeCtx({}, []))).toBe(false);
    expect(await evaluateAutostartCondition({ path: absolute }, makeCtx({}, [absolute]))).toBe(
      true,
    );
  });

  it("uses stat for the default existence check", async () => {
    const present = await autostartPathExists(process.cwd());
    expect(present).toBe(true);
    const missing = await autostartPathExists(join(process.cwd(), "__nope_not_here__"));
    expect(missing).toBe(false);
  });
});

describe("eventLoopKind.decode autoStartFile", () => {
  const base = {
    kind: "event-loop",
    fires: 0,
    trigger: { source: "mail" },
    prompt: "wake",
    listening: false,
  };

  it("carries a string autoStartFile and accepts a record without it", () => {
    const withFile = eventLoopKind.decode({ ...base, autoStartFile: "/s/job.autostart.json" }, 5);
    expect(withFile?.kind).toBe("event-loop");
    expect((withFile as { autoStartFile?: string } | undefined)?.autoStartFile).toBe(
      "/s/job.autostart.json",
    );

    const without = eventLoopKind.decode(base, 5);
    expect(without?.kind).toBe("event-loop");
    expect((without as { autoStartFile?: string } | undefined)?.autoStartFile).toBeUndefined();
  });

  it("refuses a non-string autoStartFile", () => {
    expect(eventLoopKind.decode({ ...base, autoStartFile: 42 }, 5)).toBeUndefined();
  });
});

describe("autostartStatus listing shape", () => {
  const declaration = {
    file: FILE,
    loop: { prompt: "go" },
  };

  it("projects ok with met and optional loopId/problem, invalid, and evaluated runtime", () => {
    expect(autostartStatus({ file: FILE, declaration }, undefined)).toEqual({
      status: "ok",
      met: false,
    });
    expect(autostartStatus({ file: FILE, declaration }, { met: true, loopId: "ev-1" })).toEqual({
      status: "ok",
      met: true,
      loopId: "ev-1",
    });
    expect(
      autostartStatus({ file: FILE, declaration }, { met: true, loopId: "ev-1", problem: "boom" }),
    ).toEqual({ status: "ok", met: true, loopId: "ev-1", problem: "boom" });
    expect(autostartStatus({ file: FILE, reason: "bad json" }, undefined)).toEqual({
      status: "invalid",
      reason: "bad json",
    });
  });
});

describe("evaluateAutostartWhen", () => {
  it("bounds a never-settling condition at the 3 second timeout", async () => {
    vi.useFakeTimers();
    try {
      expect(AUTOSTART_CONDITION_TIMEOUT_MS).toBe(3000);
      const pending = evaluateAutostartWhen(() => new Promise<boolean>(() => {}));
      await vi.advanceTimersByTimeAsync(AUTOSTART_CONDITION_TIMEOUT_MS);
      await expect(pending).resolves.toEqual({ ok: false, reason: "timed out after 3000ms" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("accepts booleans and rejects non-booleans", async () => {
    await expect(evaluateAutostartWhen(() => true)).resolves.toEqual({ ok: true, met: true });
    await expect(evaluateAutostartWhen(() => Promise.resolve(false))).resolves.toEqual({
      ok: true,
      met: false,
    });
    await expect(evaluateAutostartWhen(() => "true")).resolves.toEqual({
      ok: false,
      reason: "autostartWhen must return a boolean (got string)",
    });
  });
});
