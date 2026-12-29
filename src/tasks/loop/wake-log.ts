/**
 * The session-side wake diagnostics log (ADR-0067). EventRuntime takes its
 * `log` as a seam, and the composition root points that seam here so a bus
 * subscribe that falls back to a local watch leaves a line under the agent
 * directory instead of vanishing.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { appendFile, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";

export const WAKE_LOG_FILE = "wake.log";

/** Where the session-side wake diagnostics go: `<agentDir>/pretty-task/wake.log`. */
export function wakeLogPath(agentDir: string): string {
  return join(agentDir, "pretty-task", WAKE_LOG_FILE);
}

/**
 * Append one diagnostics line. A log that cannot be written must not change what
 * the caller does, so failures are swallowed the way the bus daemon's own log
 * write swallows them.
 */
export async function writeWakeLog(
  agentDir: string,
  message: string,
  now: () => number = Date.now,
): Promise<void> {
  const path = wakeLogPath(agentDir);
  const line = `${new Date(now()).toISOString()} [wake] ${message}\n`;
  await mkdir(dirname(path), { recursive: true }).catch(() => undefined);
  await appendFile(path, line).catch(() => undefined);
}
