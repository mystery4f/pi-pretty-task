/**
 * Built-in wake sources shipped with the package. A built-in is code, not a
 * source file: it is never imported from a work directory, never trusted, and
 * has no params or sidecar configuration (ADR-0073, ADR-0074).
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { join } from "node:path";
import type { BuiltinWakeSource } from "../loader.js";
import { createGitHubWakeSource, GITHUB_WAKE_SOURCE_ID } from "./github.js";
import {
  createGitHubSearchWakeSource,
  GITHUB_ISSUE_SOURCE_ID,
  GITHUB_PR_SOURCE_ID,
} from "./github-search.js";

/** Every built-in source the extension registers for one agent directory. */
export function builtinWakeSources(agentDir: string): BuiltinWakeSource[] {
  const dir = (id: string): string => join(agentDir, "pretty-task", "builtin", id);
  return [
    {
      id: GITHUB_WAKE_SOURCE_ID,
      factory: createGitHubWakeSource(),
      dir: dir(GITHUB_WAKE_SOURCE_ID),
    },
    {
      id: GITHUB_PR_SOURCE_ID,
      factory: createGitHubSearchWakeSource({ kind: "pr" }),
      dir: dir(GITHUB_PR_SOURCE_ID),
    },
    {
      id: GITHUB_ISSUE_SOURCE_ID,
      factory: createGitHubSearchWakeSource({ kind: "issue" }),
      dir: dir(GITHUB_ISSUE_SOURCE_ID),
    },
  ];
}
