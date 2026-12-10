/**
 * The handover slot (ADR-0046): the one place the load that leaves on `/reload`
 * and the load that arrives can both reach. The cases here drive the slot with
 * stand-ins for the runtime, so what is proven is the protocol — who gets what,
 * when something is let go of, and what happens to a notice nobody could send.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { describe, expect, it } from "vitest";
import { Handover, type HandoverSlot } from "../../src/entry/handover.js";
import type { SessionNotice } from "../../src/ui/notification.js";

/** A stand-in runtime that records when it is let go of, part by part. */
interface FakeRuntime {
  readonly sessions: { release(): void };
  readonly processes: { release(): void };
}

function fakeRuntime(name: string): { runtime: FakeRuntime; letGo: string[] } {
  const letGo: string[] = [];
  const part = (part: string) => ({ release: () => void letGo.push(`${name}.${part}`) });
  return { runtime: { sessions: part("sessions"), processes: part("processes") }, letGo };
}

function notice(content: string): SessionNotice {
  return { customType: "test-notice", content, details: undefined };
}

function slot(): HandoverSlot<FakeRuntime> {
  return new Map();
}

const KEY = "/session/one";
const SAME_CODE = "code-a";

describe("the handover slot", () => {
  it("answers nothing when nothing was parked for the session", () => {
    const handover = new Handover({ fingerprint: SAME_CODE, slot: slot() });

    expect(handover.claim(KEY)).toBeUndefined();
  });

  it("hands a parked runtime to the load that replaces it, once", () => {
    const shared = slot();
    const leaving = new Handover({ fingerprint: SAME_CODE, slot: shared });
    const arriving = new Handover({ fingerprint: SAME_CODE, slot: shared });
    const { runtime } = fakeRuntime("first");

    leaving.park(KEY, runtime);

    expect(arriving.claim(KEY)?.runtime).toBe(runtime);
    expect(arriving.claim(KEY)).toBeUndefined();
  });

  it("lets go of a runtime built by other code instead of taking it", () => {
    const shared = slot();
    const leaving = new Handover({ fingerprint: SAME_CODE, slot: shared });
    const arriving = new Handover({ fingerprint: "code-b", slot: shared });
    const { runtime, letGo } = fakeRuntime("other");

    leaving.park(KEY, runtime);

    expect(arriving.claim(KEY)).toBeUndefined();
    expect(letGo).toEqual(["other.sessions", "other.processes"]);
  });

  it("keeps sessions apart", () => {
    const shared = slot();
    const leaving = new Handover({ fingerprint: SAME_CODE, slot: shared });
    const arriving = new Handover({ fingerprint: SAME_CODE, slot: shared });
    const { runtime } = fakeRuntime("one");

    leaving.park(KEY, runtime);

    expect(arriving.claim("/session/two")).toBeUndefined();
    expect(arriving.claim(KEY)?.runtime).toBe(runtime);
  });

  it("lets go of a runtime nobody took before another is parked for the session", () => {
    const shared = slot();
    const leaving = new Handover({ fingerprint: SAME_CODE, slot: shared });
    const untaken = fakeRuntime("untaken");
    const { runtime: latest } = fakeRuntime("latest");

    leaving.park(KEY, untaken.runtime);
    leaving.park(KEY, latest);

    expect(untaken.letGo).toEqual(["untaken.sessions", "untaken.processes"]);
    expect(leaving.claim(KEY)?.runtime).toBe(latest);
  });

  it("carries the notices the parked load could not deliver", () => {
    const shared = slot();
    const leaving = new Handover({ fingerprint: SAME_CODE, slot: shared });
    const arriving = new Handover({ fingerprint: SAME_CODE, slot: shared });
    const { runtime } = fakeRuntime("first");

    // Nothing is parked yet: there is nobody to hand the notice to.
    leaving.stash(KEY, notice("too early"));
    leaving.park(KEY, runtime);
    leaving.stash(KEY, notice("first"));
    leaving.stash(KEY, notice("second"));

    expect(arriving.claim(KEY)?.notices.map((entry) => entry.content)).toEqual(["first", "second"]);
    // Taken: the notice has nobody waiting for it any more.
    leaving.stash(KEY, notice("too late"));
    expect(arriving.claim(KEY)).toBeUndefined();
  });

  it("is shared by every load of the process unless a test brings its own", () => {
    const key = `/session/default-slot/${crypto.randomUUID()}`;
    const leaving = new Handover<FakeRuntime>({ fingerprint: SAME_CODE });
    const arriving = new Handover<FakeRuntime>({ fingerprint: SAME_CODE });
    const { runtime } = fakeRuntime("shared");

    leaving.park(key, runtime);

    expect(arriving.claim(key)?.runtime).toBe(runtime);
  });
});
