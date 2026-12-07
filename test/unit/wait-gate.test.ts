import { describe, expect, it } from "vitest";
import { WaitGate } from "../../src/tasks/process/wait-gate.js";

function gate(startedAt = 1_000): {
  gate: WaitGate<{ startedAt: number; release: () => boolean }>;
  clock: { now: number };
} {
  const clock = { now: 1_000 + startedAt };
  return { gate: new WaitGate(() => clock.now), clock };
}

describe("WaitGate", () => {
  it("answers nothing when no wait is registered", () => {
    const { gate: g } = gate();
    expect(g.releaseOne()).toEqual({ kind: "nothing" });
    expect(g.count()).toBe(0);
  });

  it("answers ambiguous and releases none when two waits are registered", () => {
    const { gate: g } = gate();
    let released = 0;
    const release = (): boolean => {
      released += 1;
      return true;
    };
    g.add("a", { startedAt: 0, release });
    g.add("b", { startedAt: 0, release });
    expect(g.releaseOne()).toEqual({ kind: "ambiguous", waiting: 2 });
    expect(released).toBe(0);
    expect(g.count()).toBe(2);
  });

  it("releases the only wait and reports the whole seconds it held", () => {
    const { gate: g, clock } = gate();
    clock.now = 1_000;
    let released = false;
    g.add("only", { startedAt: 1_000, release: () => (released = true) });
    clock.now = 4_400;
    expect(g.releaseOne()).toEqual({
      kind: "released",
      waiter: { startedAt: 1_000, release: expect.any(Function) },
      afterSeconds: 3,
    });
    expect(released).toBe(true);
    expect(g.count()).toBe(0);
  });

  it("answers nothing for a wait that is already over and keeps the count honest", () => {
    const { gate: g } = gate();
    g.add("spent", { startedAt: 0, release: () => false });
    expect(g.releaseOne()).toEqual({ kind: "nothing" });
    expect(g.count()).toBe(1);
  });

  it("drops a wait through its own handle, and never through a later handle's key", () => {
    const { gate: g } = gate();
    const dropFirst = g.add("k", { startedAt: 0, release: () => true });
    g.add("k", { startedAt: 0, release: () => true });
    dropFirst();
    expect(g.count()).toBe(1);
  });

  it("rounds a wait shorter than half a second down to zero", () => {
    const { gate: g, clock } = gate();
    g.add("q", { startedAt: 1_000, release: () => true });
    clock.now = 1_400;
    const outcome = g.releaseOne();
    expect(outcome.kind === "released" ? outcome.afterSeconds : -1).toBe(0);
  });
});
