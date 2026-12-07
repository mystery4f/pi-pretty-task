/**
 * The kind table is the only list of arms that exists at runtime: the `Task` union
 * has no value to enumerate, so a kind that never reaches `src/tasks/kinds.ts` is
 * invisible to the store and to the panel while the compiler stays quiet about the
 * calls it does not make (ADR-0041). These cases hold the invariants the table's
 * type can only half express — every arm is present, and each module is registered
 * under the kind it answers for.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { describe, expect, it } from "vitest";

import type { TaskKind } from "../../src/tasks/base/task.js";
import { kindFor, TASK_KINDS } from "../../src/tasks/kinds.js";

const KINDS: readonly TaskKind[] = ["process", "prompt-loop", "cmd-loop", "chain"];

describe("the kind table", () => {
  it("answers for every arm of the union", () => {
    expect(Object.keys(TASK_KINDS).sort()).toEqual([...KINDS].sort());
  });

  it("registers each module under the kind it answers for", () => {
    for (const [key, module] of Object.entries(TASK_KINDS)) {
      expect(module.kind).toBe(key);
      expect(typeof module.decode).toBe("function");
      expect(typeof module.repair).toBe("function");
    }
  });

  it("only settles the kinds that said they need a second pass", () => {
    const settling = Object.values(TASK_KINDS)
      .filter((module) => module.settle !== undefined)
      .map((module) => module.kind);
    // A chain ends because its steps did; no other kind's ending depends on a record.
    expect(settling).toEqual(["chain"]);
  });

  it("refuses a kind no module answers for", () => {
    // `event-loop` is the next arm to be added (ADR-0036): until its module is
    // registered, a file that names it is corruption rather than a guess.
    expect(kindFor("event-loop")).toBeUndefined();
    expect(kindFor(undefined)).toBeUndefined();
    expect(kindFor("Process")).toBeUndefined();
  });
});
