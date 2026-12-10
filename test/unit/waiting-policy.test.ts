/**
 * The one place that decides what counts as waiting, and what one press says about
 * it (ticket #71): the counts behind the panel's hint, and the sentence the shortcut
 * answers with. Effects — the card, the status line, the window — stay with the
 * caller, so both are answerable right here.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { describe, expect, it } from "vitest";
import { type LetGoOutcome, releaseAnswer } from "../../src/entry/release.js";
import type { DetachedResult, DetachResult } from "../../src/tasks/process/foreground.js";
import { waitingHint, waitingTotal } from "../../src/tasks/process/waiting.js";

const RELEASE = "shift+alt+b";

const detached: DetachedResult = {
  kind: "detached",
  taskId: "bg-1",
  trigger: "shortcut",
  afterSeconds: 3,
};

const amid = (waiting: number): DetachResult => ({ kind: "ambiguous", waiting });

describe("the panel's hint", () => {
  it("draws nothing when nothing is waiting", () => {
    expect(waitingHint({ foreground: 0, blocked: 0, wait: 0 }, RELEASE)).toBeUndefined();
  });

  it("says a lone foreground command moves to the background", () => {
    // A foreground run has no record yet, so the hint names where it goes, not a key
    // that lets it go (ADR-0020).
    expect(waitingHint({ foreground: 1, blocked: 0, wait: 0 }, RELEASE)).toBe(
      `↪ 1 command in front · ${RELEASE} moves it to the background`,
    );
  });

  it("says one waiting call is let go", () => {
    expect(waitingHint({ foreground: 0, blocked: 1, wait: 0 }, RELEASE)).toBe(
      `↪ 1 blocked call · ${RELEASE} lets it go`,
    );
    expect(waitingHint({ foreground: 0, blocked: 0, wait: 1 }, RELEASE)).toBe(
      `↪ 1 running wait · ${RELEASE} lets it go`,
    );
  });

  it("counts every kind and lets one go when several are waiting", () => {
    expect(waitingHint({ foreground: 1, blocked: 2, wait: 0 }, RELEASE)).toBe(
      `↪ 1 command in front, 2 blocked calls · ${RELEASE} lets one go`,
    );
    expect(waitingHint({ foreground: 2, blocked: 1, wait: 3 }, RELEASE)).toBe(
      `↪ 2 commands in front, 1 blocked call, 3 running waits · ${RELEASE} lets one go`,
    );
  });

  it("adds the kinds up only here", () => {
    expect(waitingTotal({ foreground: 2, blocked: 1, wait: 3 })).toBe(6);
  });
});

describe("what one press answers", () => {
  it("says nothing for a press the user cancelled", () => {
    expect(releaseAnswer({ kind: "cancelled" })).toEqual({ kind: "silent" });
  });

  it("hands a released blocked call back for its card", () => {
    const outcome: LetGoOutcome = { kind: "blocked", result: detached, messageSent: false };
    expect(releaseAnswer(outcome)).toEqual({ kind: "blocked", result: detached });
  });

  it("names the tasks a released wait was for", () => {
    const one = releaseAnswer({ kind: "wait", ids: ["bg-1"], messageSent: false });
    const two = releaseAnswer({ kind: "wait", ids: ["bg-1", "bg-2"], messageSent: false });
    expect(one).toEqual({
      kind: "notice",
      text: "Let the wait for bg-1 go; the task is still running.",
    });
    expect(two).toEqual({
      kind: "notice",
      text: "Let the wait for bg-1, bg-2 go; the tasks are still running.",
    });
  });

  it("stays quiet about a detach the runner already announced", () => {
    // Two toasts for one press read as two events (ADR-0020).
    const outcome: LetGoOutcome = { kind: "foreground", result: detached, messageSent: true };
    expect(releaseAnswer(outcome)).toEqual({ kind: "silent" });
  });

  it("warns when the press could not move anything", () => {
    const outcome: LetGoOutcome = { kind: "foreground", result: amid(2), messageSent: false };
    const answer = releaseAnswer(outcome);
    expect(answer.kind).toBe("warning");
  });

  it("keeps the message that went out before the call ended", () => {
    const outcome: LetGoOutcome = {
      kind: "foreground",
      result: { kind: "nothing" },
      messageSent: true,
    };
    expect(releaseAnswer(outcome)).toEqual({
      kind: "notice",
      text: "The message was sent, but the call ended before it could be released.",
    });
  });
});
