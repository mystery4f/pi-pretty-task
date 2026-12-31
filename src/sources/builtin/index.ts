/**
 * Built-in wake sources shipped with the package. A built-in is code, not a
 * source file: it is never imported from a work directory, never trusted, and
 * has no params or sidecar configuration (ADR-0072).
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { join } from "node:path";
import type { BuiltinWakeSource } from "../loader.js";
import { createGitHubWakeSource, GITHUB_WAKE_SOURCE_ID } from "./github.js";

/** Every built-in source the extension registers for one agent directory. */
export function builtinWakeSources(agentDir: string): BuiltinWakeSource[] {
  return [
    {
      id: GITHUB_WAKE_SOURCE_ID,
      factory: createGitHubWakeSource(),
      dir: join(agentDir, "pretty-task", "builtin", GITHUB_WAKE_SOURCE_ID),
    },
  ];
}
