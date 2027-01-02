/**
 * The limits a process task runs under: how long an optional runtime cap lasts,
 * and how long a wait may hold the turn.
 *
 * The output byte cap is configuration, so `settings.ts` reads it; the parsing
 * rule it needs is the same one that applies here — values that come from
 * outside are parsed explicitly and never coerced on the way to the store.
 * `Number()` on a typo yields `NaN`, and a `NaN` byte cap compares false against
 * every byte count, so the first chunk of every task would look like the cap and
 * every task would die at once. An invalid value has to stop the extension with a
 * message that names the key instead.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { settingDefaultNumber } from "../../config/settings-schema.js";

/** Bytes of output one process task keeps before the cap stops it. */
export const DEFAULT_OUTPUT_CAP_BYTES = settingDefaultNumber("outputCapBytes");

/** The output byte cap; see `docs/configuration.md`. */
export const OUTPUT_CAP_ENV = "PI_PRETTY_TASK_OUTPUT_CAP_BYTES";

/** Process tasks one session may run at once; the promise `docs/scope-v1.md` makes. */
export const DEFAULT_MAX_RUNNING_TASKS = settingDefaultNumber("maxRunningTasks");

/** The running-task cap in whole tasks; see `docs/configuration.md`. */
export const MAX_RUNNING_TASKS_ENV = "PI_PRETTY_TASK_MAX_RUNNING_TASKS";

/** The longest delay `setTimeout` honours; a longer one fires immediately. */
export const MAX_TIMEOUT_MS = 2_147_483_647;

/** Default wait for `pretty_task_bg_wait`, in seconds. */
export const DEFAULT_WAIT_SECONDS = 60;

/** Default bound on a blocking `pretty_task_bg_run` wait, in seconds. */
export const DEFAULT_HOLD_SECONDS = 120;

/**
 * Longest wait a call may hold the turn for: `pretty_task_bg_wait`'s window and a
 * blocking run's `waitSeconds` share it. A wait holds the turn, so its bound is much
 * tighter than a task's runtime cap.
 */
export const MAX_WAIT_SECONDS = 600;

/**
 * Turn a runtime cap in seconds into milliseconds, or explain why it is not
 * usable. Whole milliseconds only, and no further than `setTimeout` can count:
 * past that Node clamps the delay to 1ms, which would time out every task at
 * once — a cliff to report, not to fall off.
 */
export function parseTimeoutSeconds(seconds: number): number {
  const timeoutMs = Math.round(seconds * 1000);
  if (!Number.isFinite(seconds) || seconds <= 0 || timeoutMs < 1 || timeoutMs > MAX_TIMEOUT_MS) {
    throw new RangeError(
      `timeoutSeconds must be a positive number of seconds no larger than ${String(MAX_TIMEOUT_MS / 1000)}; received ${String(seconds)}`,
    );
  }
  return timeoutMs;
}

/**
 * Turn a `pretty_task_bg_wait` timeout into milliseconds. Absent means the tool's default;
 * an explicit value must stay inside the wait's own, much tighter bound.
 */
export function parseWaitSeconds(seconds: number | undefined): number {
  if (seconds === undefined) return DEFAULT_WAIT_SECONDS * 1000;
  const timeoutMs = Math.round(seconds * 1000);
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds > MAX_WAIT_SECONDS || timeoutMs < 1) {
    throw new RangeError(
      `timeoutSeconds must be a positive number no larger than ${String(MAX_WAIT_SECONDS)}; received ${String(seconds)}. Call pretty_task_bg_wait in slices of at most ${String(MAX_WAIT_SECONDS)} seconds when a task needs longer.`,
    );
  }
  return timeoutMs;
}

/**
 * Turn a blocking run's `waitSeconds` into milliseconds, or explain why it is not
 * usable. Absent means `DEFAULT_HOLD_SECONDS`: a blocking run always carries a
 * bound, so a wait that guessed too small answers with where the task got to
 * instead of holding the turn (ADR-0027).
 */
export function parseHoldSeconds(seconds: number | undefined): number {
  if (seconds === undefined) return DEFAULT_HOLD_SECONDS * 1000;
  const timeoutMs = Math.round(seconds * 1000);
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds > MAX_WAIT_SECONDS || timeoutMs < 1) {
    throw new RangeError(
      `waitSeconds must be a positive number no larger than ${String(MAX_WAIT_SECONDS)}; received ${String(seconds)}`,
    );
  }
  return timeoutMs;
}
/** Default window `pretty_task_bg_logs` follows a task's output for, in seconds. */
export const DEFAULT_FOLLOW_SECONDS = 10;

/** Longest window a single follow read may hold the turn for. */
export const MAX_FOLLOW_SECONDS = 60;

/**
 * Turn a `pretty_task_bg_logs` follow window into milliseconds. Absent means the tool's
 * default; an explicit value must stay inside the follow's tighter bound.
 */
export function parseFollowSeconds(seconds: number | undefined): number {
  if (seconds === undefined) return DEFAULT_FOLLOW_SECONDS * 1000;
  const windowMs = Math.round(seconds * 1000);
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds > MAX_FOLLOW_SECONDS || windowMs < 1) {
    throw new RangeError(
      `timeoutSeconds must be a positive number no larger than ${String(MAX_FOLLOW_SECONDS)}; received ${String(seconds)}. Poll pretty_task_bg_logs with follow in slices of at most ${String(MAX_FOLLOW_SECONDS)} seconds.`,
    );
  }
  return windowMs;
}
