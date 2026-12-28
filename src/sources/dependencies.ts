/**
 * Dependency check and install for a wake-source workspace.
 *
 * A workspace's `package.json` declares packages its sources import, and
 * `node_modules` holds what npm actually installed. The declaration is hashed
 * into a stamp beside node_modules; `npm install` runs only when the
 * declaration changed, a declared package is missing, or an existing
 * declaration has no stamp. The default scaffold is skipped: its only package
 * is the shared `@types/node`, and a fresh session must not wait on the
 * network for a file nobody asked to install.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import {
  projectWakeSourceWorkspaceDirectory,
  userWakeSourceWorkspaceDirectory,
} from "./workspace.js";

const STAMP_FILE = ".pi-pretty-task-install-hash";
const NPM_INSTALL_ARGS = ["install", "--no-audit", "--no-fund"] as const;
const NPM_INSTALL_TIMEOUT_MS = 120_000;
const MAX_OUTPUT = 4 * 1024 * 1024;
const DEPENDENCY_SECTIONS = ["dependencies", "devDependencies", "optionalDependencies"] as const;
const REQUIRED_SECTIONS = new Set<string>(["dependencies", "devDependencies"]);

/** The default scaffold's dependency declaration; never installed by itself. */
const SCAFFOLD_DEPENDENCIES = JSON.stringify({
  dependencies: {},
  devDependencies: { "@types/node": "^24.0.0" },
  optionalDependencies: {},
});

/** Runs `npm install` in a workspace; tests replace it with a fake. */
export type NpmInstallRunner = (
  workspaceDir: string,
) => Promise<{ readonly ok: boolean; readonly output?: string }>;

export interface WorkspaceDependenciesResult {
  readonly workspaceDir: string;
  readonly ran: boolean;
  readonly ok: boolean;
  readonly detail?: string;
}

export interface ScopeDependenciesOptions {
  readonly agentDir: string;
  readonly projectDir: string;
  readonly runNpmInstall?: NpmInstallRunner;
}

type DependencyMap = Record<string, string>;

interface DeclaredDependencies {
  readonly normalized: string;
  readonly required: readonly string[];
}

function dependencyMap(value: unknown): DependencyMap {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  const entries = Object.entries(value as Record<string, unknown>).filter(
    (entry): entry is [string, string] => typeof entry[1] === "string",
  );
  entries.sort(([left], [right]) => left.localeCompare(right));
  return Object.fromEntries(entries);
}

function readDeclared(packageJson: Record<string, unknown>): DeclaredDependencies {
  const sections: Record<string, DependencyMap> = {};
  const required = new Set<string>();
  for (const section of DEPENDENCY_SECTIONS) {
    const map = dependencyMap(packageJson[section]);
    sections[section] = map;
    if (REQUIRED_SECTIONS.has(section)) {
      for (const name of Object.keys(map)) required.add(name);
    }
  }
  return {
    required: [...required].sort(),
    normalized: JSON.stringify({
      dependencies: sections.dependencies,
      devDependencies: sections.devDependencies,
      optionalDependencies: sections.optionalDependencies,
    }),
  };
}

function declarationHash(declared: DeclaredDependencies): string {
  return createHash("sha256").update(declared.normalized).digest("hex");
}

async function packageExists(workspaceDir: string, name: string): Promise<boolean> {
  try {
    await stat(join(workspaceDir, "node_modules", name, "package.json"));
    return true;
  } catch {
    return false;
  }
}

async function missingPackages(
  workspaceDir: string,
  declared: DeclaredDependencies,
): Promise<string[]> {
  const missing: string[] = [];
  for (const name of declared.required) {
    if (!(await packageExists(workspaceDir, name))) missing.push(name);
  }
  return missing;
}

async function readStamp(stampPath: string): Promise<string | undefined> {
  try {
    return (await readFile(stampPath, "utf8")).trim();
  } catch {
    return undefined;
  }
}

async function writeStamp(stampPath: string, hash: string): Promise<void> {
  try {
    await mkdir(dirname(stampPath), { recursive: true });
    await writeFile(stampPath, `${hash}\n`);
  } catch {
    // A read-only workspace must not fail the reload.
  }
}

function outputTail(output: string | undefined): string | undefined {
  if (output === undefined) return undefined;
  const trimmed = output.trim();
  if (trimmed.length === 0) return undefined;
  return trimmed.length > 800 ? trimmed.slice(-800) : trimmed;
}

/** One log or command line for an install outcome; undefined when nothing ran. */
export function formatDependencyResult(result: WorkspaceDependenciesResult): string | undefined {
  if (!result.ran) return undefined;
  if (result.ok) return `Workspace dependencies installed: ${result.workspaceDir}`;
  return `Workspace dependencies install failed: ${result.workspaceDir}: ${result.detail ?? "unknown error"}`;
}

/** Run npm install through the platform shell; never rejects. */
export function runNpmInstall(
  workspaceDir: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ readonly ok: boolean; readonly output?: string }> {
  return new Promise((resolve) => {
    const done = (error: Error | null, stdout: string | Buffer, stderr: string | Buffer) => {
      const output = outputTail(`${String(stdout ?? "")}${String(stderr ?? "")}`);
      if (error) {
        resolve({ ok: false, output: output ?? error.message });
        return;
      }
      resolve(output === undefined ? { ok: true } : { ok: true, output });
    };
    try {
      if (process.platform === "win32") {
        const comspec = env.ComSpec ?? "cmd.exe";
        execFile(
          comspec,
          ["/d", "/s", "/c", `"npm ${NPM_INSTALL_ARGS.join(" ")}"`],
          {
            cwd: workspaceDir,
            windowsVerbatimArguments: true,
            windowsHide: true,
            timeout: NPM_INSTALL_TIMEOUT_MS,
            maxBuffer: MAX_OUTPUT,
          },
          done,
        );
        return;
      }
      execFile(
        "npm",
        [...NPM_INSTALL_ARGS],
        {
          cwd: workspaceDir,
          windowsHide: true,
          timeout: NPM_INSTALL_TIMEOUT_MS,
          maxBuffer: MAX_OUTPUT,
        },
        done,
      );
    } catch (error) {
      resolve({ ok: false, output: error instanceof Error ? error.message : String(error) });
    }
  });
}

/**
 * Check one workspace's declared dependencies and install them when needed.
 * Never throws and never fails the reload; callers report `detail` on failure.
 */
export async function ensureWorkspaceDependencies(
  workspaceDir: string,
  runInstall: NpmInstallRunner = runNpmInstall,
): Promise<WorkspaceDependenciesResult> {
  let raw: string;
  try {
    raw = await readFile(join(workspaceDir, "package.json"), "utf8");
  } catch {
    return { workspaceDir, ran: false, ok: true };
  }
  let packageJson: Record<string, unknown>;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return { workspaceDir, ran: false, ok: true };
    }
    packageJson = parsed as Record<string, unknown>;
  } catch {
    return { workspaceDir, ran: false, ok: true };
  }
  const declared = readDeclared(packageJson);
  if (declared.normalized === SCAFFOLD_DEPENDENCIES) {
    return { workspaceDir, ran: false, ok: true };
  }
  const hash = declarationHash(declared);
  const stampPath = join(workspaceDir, "node_modules", STAMP_FILE);
  const stamp = await readStamp(stampPath);
  const missing = await missingPackages(workspaceDir, declared);
  if (stamp === hash && missing.length === 0) {
    return { workspaceDir, ran: false, ok: true };
  }
  if (stamp === undefined && missing.length === 0) {
    await writeStamp(stampPath, hash);
    return { workspaceDir, ran: false, ok: true };
  }
  const installed = await runInstall(workspaceDir);
  if (installed.ok) {
    await writeStamp(stampPath, hash);
    return { workspaceDir, ran: true, ok: true };
  }
  return {
    workspaceDir,
    ran: true,
    ok: false,
    detail: outputTail(installed.output) ?? "npm install failed without output",
  };
}

/** Check both workspaces a session uses, user level first. */
export async function ensureScopeWakeSourceDependencies(
  options: ScopeDependenciesOptions,
): Promise<readonly WorkspaceDependenciesResult[]> {
  const runInstall = options.runNpmInstall ?? runNpmInstall;
  const user = await ensureWorkspaceDependencies(
    userWakeSourceWorkspaceDirectory(options.agentDir),
    runInstall,
  );
  const project = await ensureWorkspaceDependencies(
    projectWakeSourceWorkspaceDirectory(options.projectDir),
    runInstall,
  );
  return [user, project];
}
