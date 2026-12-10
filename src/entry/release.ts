/**
 * The release key's policy: which single waiting call one press lets go, and the
 * steering message that may ride along with it (ADR-0020, ADR-0025, ADR-0040).
 *
 * It lives outside the extension because it is a decision, not wiring: the number
 * of candidates, the editor round trip, and whether the message goes before or
 * after the release are all rules the composition root has no business holding.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type {
  DetachedResult,
  DetachResult,
  ForegroundRunner,
} from "../tasks/process/foreground.js";
import { describeDetach } from "../tasks/process/foreground.js";
import type { ProcessTasks } from "../tasks/process/process-tasks.js";
import { countWaiting, waitingTotal } from "../tasks/process/waiting.js";

export type { LetGoOptions, LetGoOutcome };
export { letOneGo, RELEASE_MESSAGE_TITLE, sendSteer };

const RELEASE_MESSAGE_TITLE = "Message to send with the release (Esc cancels, blank releases only)";
const STEER_WAIT_MS = 100;
const STEER_POLL_MS = 5;

/**
 * Which of the three kinds of waiting call one key press let go, and what it answered.
 * The split matters for the trace each press leaves: a foreground detach is announced
 * by the runner, which owns the entry, while a blocked call has no runner — the caller
 * of this function draws that card (ADR-0020, ADR-0025).
 *
 * `cancelled` is the editor's Esc: the press leaves no trace, so the caller must not
 * report it as "nothing is waiting".
 */
type LetGoOutcome =
  | { readonly kind: "cancelled" }
  | { readonly kind: "foreground"; readonly result: DetachResult; readonly messageSent: boolean }
  | { readonly kind: "blocked"; readonly result: DetachedResult; readonly messageSent: boolean }
  | { readonly kind: "wait"; readonly ids: readonly string[]; readonly messageSent: boolean };

interface LetGoOptions {
  /** Opens only after the zero/many precheck passes; undefined means Esc. */
  readonly editor?: () => Promise<string | undefined>;
  /** Streaming: the message must be queued before the call is released. */
  readonly sendBeforeRelease?: (text: string) => Promise<void>;
  /** Idle: the call is released first, then the message is queued. */
  readonly sendAfterRelease?: (text: string) => Promise<void>;
}

/**
 * Hand the text to pi as a steer message and wait until pi reports it queued.
 * `pi.sendUserMessage` returns void, so awaiting it is not a barrier: pi accepts the
 * text into the queue asynchronously, and only `hasPendingMessages()` says it arrived.
 * A 100ms ceiling keeps a swallowing input handler from hiding behind a hung release.
 */
async function sendSteer(
  pi: ExtensionAPI,
  ctx: { hasPendingMessages(): boolean },
  text: string,
): Promise<void> {
  if (ctx.hasPendingMessages()) {
    throw new Error("A message is already queued; refusing to mix in another.");
  }
  pi.sendUserMessage(text, { deliverAs: "steer" });
  const deadline = Date.now() + STEER_WAIT_MS;
  while (!ctx.hasPendingMessages()) {
    if (Date.now() >= deadline) {
      throw new Error(
        "The steering message was not delivered within 100ms; the call was not released.",
      );
    }
    await new Promise((resolve) => setTimeout(resolve, STEER_POLL_MS));
  }
}

/**
 * Let exactly one waiting call go: the foreground command, or a call blocked on
 * `wait: true`. Both are counted together because a key press cannot know which
 * kind the user means, and with more than one candidate it acts on none.
 *
 * The editor opens only for a single candidate, and the count is taken again after
 * it closes: a command that ended while the reader typed must not send the message
 * on its way out, and a different sole call may replace the one the reader saw.
 */
async function letOneGo(
  foreground: ForegroundRunner,
  tasks: ProcessTasks,
  options: LetGoOptions = {},
): Promise<LetGoOutcome> {
  const firstWaiting = waitingTotal(countWaiting(foreground, tasks));
  if (firstWaiting === 0) {
    return { kind: "foreground", result: { kind: "nothing" }, messageSent: false };
  }
  if (firstWaiting > 1) {
    return {
      kind: "foreground",
      result: { kind: "ambiguous", waiting: firstWaiting },
      messageSent: false,
    };
  }

  const draft = options.editor === undefined ? "" : await options.editor();
  if (draft === undefined) return { kind: "cancelled" };
  const text = draft.trim() === "" ? undefined : draft;

  const counts = countWaiting(foreground, tasks);
  const inFront = counts.foreground;
  const waiting = waitingTotal(counts);
  if (waiting === 0) {
    return { kind: "foreground", result: { kind: "nothing" }, messageSent: false };
  }
  if (waiting > 1) {
    return {
      kind: "foreground",
      result: { kind: "ambiguous", waiting },
      messageSent: false,
    };
  }

  let messageSent = false;
  if (text !== undefined && options.sendBeforeRelease !== undefined) {
    await options.sendBeforeRelease(text);
    messageSent = true;
  }

  if (inFront === 1) {
    const result = await foreground.detachOnlyOne();
    if (text !== undefined && options.sendAfterRelease !== undefined) {
      await options.sendAfterRelease(text);
      messageSent = true;
    }
    return { kind: "foreground", result, messageSent };
  }

  const released = tasks.releaseBlocked();
  if (released.kind === "released") {
    // The receipt a foreground detach gets, because this is the same event from the
    // reader's side: the call stops waiting and the record keeps running.
    const result: DetachedResult = {
      kind: "detached",
      taskId: released.taskId,
      trigger: "shortcut",
      afterSeconds: released.afterSeconds,
    };
    if (text !== undefined && options.sendAfterRelease !== undefined) {
      await options.sendAfterRelease(text);
      messageSent = true;
    }
    return { kind: "blocked", result, messageSent };
  }
  if (released.kind === "ambiguous") {
    return { kind: "foreground", result: { kind: "nothing" }, messageSent };
  }

  const releasedWait = tasks.releaseWait();
  if (releasedWait.kind !== "released") {
    return { kind: "foreground", result: { kind: "nothing" }, messageSent };
  }
  if (text !== undefined && options.sendAfterRelease !== undefined) {
    await options.sendAfterRelease(text);
    messageSent = true;
  }
  return { kind: "wait", ids: releasedWait.ids, messageSent };
}

/**
 * What one press tells the user, decided next to the policy that ran rather than
 * in the composition root (ticket #71). Effects stay with the caller: it alone
 * knows the window, the card and the toasts a release leaves behind.
 *
 * `silent` is a real answer: a cancelled press leaves no trace, and a detach the
 * runner announced must not be announced twice (ADR-0020).
 */
export type ReleaseAnswer =
  | { readonly kind: "silent" }
  | { readonly kind: "blocked"; readonly result: DetachedResult }
  | { readonly kind: "notice"; readonly text: string }
  | { readonly kind: "warning"; readonly text: string };

export function releaseAnswer(outcome: LetGoOutcome): ReleaseAnswer {
  if (outcome.kind === "cancelled") return { kind: "silent" };
  if (outcome.kind === "blocked") return { kind: "blocked", result: outcome.result };
  if (outcome.kind === "wait") {
    const one = outcome.ids.length === 1;
    return {
      kind: "notice",
      text: `Let the wait for ${outcome.ids.join(", ")} go; the task${one ? " is" : "s are"} still running.`,
    };
  }
  if (outcome.messageSent && outcome.result.kind === "nothing") {
    return {
      kind: "notice",
      text: "The message was sent, but the call ended before it could be released.",
    };
  }
  if (outcome.result.kind !== "detached") {
    return { kind: "warning", text: describeDetach(outcome.result) };
  }
  return { kind: "silent" };
}
