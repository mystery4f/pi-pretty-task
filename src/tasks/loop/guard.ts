/**
 * The gate one due fire of a prompt loop must pass before it wakes the model
 * (ADR-0033, ADR-0035): a path to stat, or a command to run and judge by its exit
 * code. A refusal is an answer, not an exception — the pump records it and moves
 * the schedule on.
 *
 * The command gate runs here rather than as a task: it has no id, no fire history
 * and no panel row, so its output goes to one file of its own and the caller
 * decides what part of that output the wake carries.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { mkdir, rm, stat, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import { readOutputTail } from "../base/output.js";
import { loopGuardOutputPath } from "../base/runtime-state.js";
import type { EventLoopTask, GuardCommand, PromptLoopTask } from "../base/task.js";
import type { ProcessExit, RunningProcess, StartProcessOptions } from "../process/supervisor.js";

/** How long a guard command may run when the loop names no `timeoutSeconds`. */
export const DEFAULT_GUARD_TIMEOUT_SECONDS = 10;

/** Bytes one guard run may leave in its output file; later bytes are dropped. */
export const GUARD_OUTPUT_CAP_BYTES = 64 * 1024;

/** Lines of a passing command's output a wake carries, at most. */
export const GUARD_CONTEXT_LINES = 20;

/** Characters of that output a wake carries, at most. */
export const GUARD_CONTEXT_CHARS = 2000;

/** What the gate answered about one fire. */
export interface GuardVerdict {
  /** Why the fire stays asleep, in one line; absent means it may wake the model. */
  readonly refusal?: string;
  /** What a passing command printed, for the wake to carry; absent when it said nothing. */
  readonly context?: string;
}

/** How a guard command is started; the real supervisor unless a test says otherwise. */
export type GuardSupervise = (options: StartProcessOptions) => RunningProcess;

export interface GuardRunOptions {
  /** The session directory: where a guard command runs and writes its output. */
  readonly directory: string;
  readonly supervise: GuardSupervise;
}

/**
 * The gate's answer for one fire. Fails closed on every branch that is not "the
 * path is there" or "the exit code matched": a gate that cannot answer must not
 * wake the model, because the loops that need one are the loops nobody is watching.
 */
export async function evaluateGuard(
  task: PromptLoopTask | EventLoopTask,
  options: GuardRunOptions,
): Promise<GuardVerdict> {
  const guard = task.guard;
  if (guard === undefined) return {};
  if ("command" in guard) return runCommandGuard(guard, task, options);
  return checkPath(guard.path);
}

/** A missing path is the ordinary refusal and says so in its own words (ADR-0033). */
async function checkPath(path: string): Promise<GuardVerdict> {
  try {
    await stat(path);
    return {};
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return { refusal: `${path} does not exist` };
    return { refusal: `could not read ${path}: ${messageOf(error)}` };
  }
}

/**
 * Run the command and judge it by its exit code alone: the code is the shell's own
 * contract, while parsing the output would make the plugin guess at a format the
 * user never promised (ADR-0035).
 */
async function runCommandGuard(
  guard: GuardCommand,
  task: PromptLoopTask | EventLoopTask,
  options: GuardRunOptions,
): Promise<GuardVerdict> {
  const outputPath = loopGuardOutputPath(options.directory, task.id);
  try {
    await mkdir(dirname(outputPath), { recursive: true });
    // The file describes this run, so the previous answer must not survive in it.
    await writeFile(outputPath, "");
  } catch (error) {
    return { refusal: `could not prepare the guard log: ${messageOf(error)}` };
  }

  const seconds = guard.timeoutSeconds ?? DEFAULT_GUARD_TIMEOUT_SECONDS;
  let running: RunningProcess;
  try {
    running = options.supervise({
      command: guard.command,
      cwd: options.directory,
      outputPath,
      maxOutputBytes: GUARD_OUTPUT_CAP_BYTES,
    });
  } catch (error) {
    return { refusal: `guard command could not start: ${messageOf(error)}` };
  }

  const outcome = await settle(running, seconds * 1000);
  if (outcome === "stopped") {
    const detail = await stopOutcome(running);
    return { refusal: `guard command was stopped after ${String(seconds)}s (${detail})` };
  }
  if ("error" in outcome) {
    return { refusal: `guard command could not run: ${messageOf(outcome.error)}` };
  }

  const exit: ProcessExit = outcome;
  if (exit.exitCode === null) {
    const signal = exit.signal === null ? "a signal" : exit.signal;
    return { refusal: `guard command ended on ${signal} without an exit code` };
  }
  if (!guard.notifyExitCodes.includes(exit.exitCode)) {
    return {
      refusal: `guard command exited ${String(exit.exitCode)}; only ${guard.notifyExitCodes
        .map((code) => `exit ${String(code)}`)
        .join(", ")} means there is something to do`,
    };
  }

  const context = await readContextTail(outputPath);
  return context === undefined ? {} : { context };
}

/**
 * Wait for the command, or stop it once the cap is spent. A tree that survived the
 * stop answers right away instead of leaving the pump waiting for an exit that may
 * never come.
 */
async function settle(
  running: RunningProcess,
  timeoutMs: number,
): Promise<ProcessExit | { error: unknown } | "stopped"> {
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<"stopped">((resolve) => {
    timer = setTimeout(() => resolve("stopped"), timeoutMs);
    timer.unref?.();
  });
  try {
    const settled = await Promise.race([
      running.exit.then(
        (exit): ProcessExit => exit,
        (error: unknown) => ({ error }),
      ),
      expired,
    ]);
    if (settled !== "stopped") return settled;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }

  // The cap is spent: stop the whole tree the way a task is stopped, and give the
  // exit bookkeeping a moment so a stop that ended it is read as ended.
  const stopped = running.stop().catch(() => undefined);
  await Promise.race([
    stopped,
    running.exit.catch(() => undefined),
    new Promise<void>((resolve) => setTimeout(resolve, 250).unref?.()),
  ]);
  return "stopped";
}

async function stopOutcome(running: RunningProcess): Promise<string> {
  try {
    const result = await running.stop();
    return result.detail === undefined ? result.outcome : `${result.outcome}: ${result.detail}`;
  } catch (error) {
    return `could not stop the tree: ${messageOf(error)}`;
  }
}

/** The part of a passing command's output the wake carries; absent when it printed nothing. */
async function readContextTail(outputPath: string): Promise<string | undefined> {
  try {
    const tail = await readOutputTail(outputPath, {
      lines: GUARD_CONTEXT_LINES,
      maxBytes: GUARD_CONTEXT_CHARS,
    });
    const text = tail.text.trim();
    if (text.length === 0) return undefined;
    return text.length <= GUARD_CONTEXT_CHARS ? text : text.slice(-GUARD_CONTEXT_CHARS);
  } catch {
    // A wake that lost its context note is still a correct wake.
    return undefined;
  }
}

/**
 * The wake text with the gate's answer behind it, so the turn starts knowing what
 * the command just found instead of spending a tool call to look again (ADR-0035).
 */
export function withGuardContext(prompt: string, context: string | undefined): string {
  if (context === undefined) return prompt;
  return `${prompt}\n\nWhat the guard command printed before this fire:\n${context}`;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Drop a loop's guard log with the loop: a gate nobody can address leaves no file. */
export async function removeGuardOutput(directory: string, loopId: string): Promise<void> {
  await rm(loopGuardOutputPath(directory, loopId), { force: true });
}
