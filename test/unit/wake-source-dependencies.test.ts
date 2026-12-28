/**
 * Workspace dependency auto-install: a changed package.json declaration runs
 * npm install once before sources import, and the reload reports the outcome.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  ensureWorkspaceDependencies,
  loadWakeSources,
  type NpmInstallRunner,
} from "../../src/sources/index.js";
import { formatReloadReport } from "../../src/ui/source-commands.js";
import { makeTempDir } from "../support/processes.js";

const SCAFFOLD = JSON.stringify({
  private: true,
  type: "module",
  devDependencies: { "@types/node": "^24.0.0" },
});

async function makeWorkspace(): Promise<{ root: { dispose(): Promise<void> }; dir: string }> {
  const root = await makeTempDir();
  const dir = join(root.path, "workspace");
  await mkdir(dir, { recursive: true });
  return { root, dir };
}

function failingRunner(): NpmInstallRunner {
  return async () => {
    throw new Error("npm install should not have run");
  };
}

describe("workspace dependency install", () => {
  it("skips the default scaffold and an unchanged installed workspace", async () => {
    const { root, dir } = await makeWorkspace();
    try {
      await writeFile(join(dir, "package.json"), SCAFFOLD);
      const scaffold = await ensureWorkspaceDependencies(dir, failingRunner());
      expect(scaffold.ran).toBe(false);
      expect(scaffold.ok).toBe(true);

      await writeFile(
        join(dir, "package.json"),
        JSON.stringify({ dependencies: { lodash: "^4.17.21" } }),
      );
      const dep = join(dir, "node_modules", "lodash");
      await mkdir(dep, { recursive: true });
      await writeFile(
        join(dep, "package.json"),
        JSON.stringify({ name: "lodash", version: "4.17.21" }),
      );
      const installed = await ensureWorkspaceDependencies(dir, failingRunner());
      expect(installed.ran).toBe(false);
      expect(installed.ok).toBe(true);
      const again = await ensureWorkspaceDependencies(dir, failingRunner());
      expect(again.ran).toBe(false);
    } finally {
      await root.dispose();
    }
  });

  it("installs a missing dependency once and reinstalls when the declaration changes", async () => {
    const { root, dir } = await makeWorkspace();
    try {
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify({ dependencies: { lodash: "^4.17.21" } }),
      );
      let calls = 0;
      const runner: NpmInstallRunner = async (workspaceDir) => {
        calls++;
        const dep = join(workspaceDir, "node_modules", "lodash");
        await mkdir(dep, { recursive: true });
        await writeFile(
          join(dep, "package.json"),
          JSON.stringify({ name: "lodash", version: "4.17.21" }),
        );
        return { ok: true, output: "added 1 package" };
      };

      const first = await ensureWorkspaceDependencies(dir, runner);
      expect(first).toMatchObject({ ran: true, ok: true, workspaceDir: dir });
      expect(calls).toBe(1);
      const second = await ensureWorkspaceDependencies(dir, runner);
      expect(second.ran).toBe(false);
      expect(calls).toBe(1);

      await writeFile(
        join(dir, "package.json"),
        JSON.stringify({ dependencies: { lodash: "^4.18.0" } }),
      );
      const bumped = await ensureWorkspaceDependencies(dir, runner);
      expect(bumped.ran).toBe(true);
      expect(calls).toBe(2);
      const steady = await ensureWorkspaceDependencies(dir, runner);
      expect(steady.ran).toBe(false);
      expect(calls).toBe(2);
    } finally {
      await root.dispose();
    }
  });

  it("reports npm failure and retries on the next check", async () => {
    const { root, dir } = await makeWorkspace();
    try {
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify({ dependencies: { lodash: "^4.17.21" } }),
      );
      let calls = 0;
      const failing: NpmInstallRunner = async () => {
        calls++;
        return { ok: false, output: "npm ERR! network offline" };
      };
      const failed = await ensureWorkspaceDependencies(dir, failing);
      expect(failed.ran).toBe(true);
      expect(failed.ok).toBe(false);
      expect(failed.detail).toContain("network offline");
      const retried = await ensureWorkspaceDependencies(dir, failing);
      expect(retried.ran).toBe(true);
      expect(calls).toBe(2);
    } finally {
      await root.dispose();
    }
  });

  it("installs workspace dependencies before a source imports them", async () => {
    const root = await makeTempDir();
    try {
      const agentDir = join(root.path, "agent");
      const projectDir = join(root.path, "project");
      const workspace = join(agentDir, "pretty-task");
      const sources = join(workspace, "sources");
      await mkdir(sources, { recursive: true });
      await writeFile(
        join(workspace, "package.json"),
        JSON.stringify({
          private: true,
          type: "module",
          dependencies: { "auto-dep": "^1.0.0" },
        }),
      );
      await writeFile(
        join(sources, "uses-dep.ts"),
        [
          'import { value } from "auto-dep";',
          'import type { WakeSource, WakeSourceContext } from "pi-pretty-task/wake-source";',
          "export default (ctx: WakeSourceContext): WakeSource => ({",
          '  id: "uses-dep",',
          "  watch() { void value; },",
          "  stop() {},",
          "});",
          "",
        ].join("\n"),
      );
      let installs = 0;
      const runNpmInstall: NpmInstallRunner = async (dir) => {
        installs++;
        const dep = join(dir, "node_modules", "auto-dep");
        await mkdir(dep, { recursive: true });
        await writeFile(
          join(dep, "package.json"),
          JSON.stringify({
            name: "auto-dep",
            version: "1.0.0",
            type: "module",
            exports: "./index.js",
          }),
        );
        await writeFile(join(dep, "index.js"), "export const value = 7;\n");
        return { ok: true };
      };

      const first = await loadWakeSources({
        agentDir,
        projectDir,
        sessionId: "s1",
        runNpmInstall,
      });
      expect(first.entries.map((entry) => entry.id)).toEqual(["uses-dep"]);
      expect(first.dependencies[0]?.ran).toBe(true);
      expect(installs).toBe(1);
      for (const loaded of first.loaded) await loaded.stop();

      const second = await loadWakeSources({
        agentDir,
        projectDir,
        sessionId: "s1",
        runNpmInstall,
      });
      expect(second.dependencies[0]?.ran).toBe(false);
      expect(installs).toBe(1);
      for (const loaded of second.loaded) await loaded.stop();
    } finally {
      await root.dispose();
    }
  });

  it("formats dependency install results in a reload report", () => {
    const report = {
      ok: true,
      added: [],
      changed: [],
      removed: [],
      unchanged: [],
      kept: [],
      conflicts: [],
      failures: [],
      pending: [],
      notices: [],
      dependencies: [
        { workspaceDir: "/w", ran: true, ok: true },
        { workspaceDir: "/p", ran: true, ok: false, detail: "npm ERR! offline" },
      ],
      listening: [],
    };
    const text = formatReloadReport(report);
    expect(text).toContain("Workspace dependencies installed: /w");
    expect(text).toContain("Workspace dependencies install failed: /p: npm ERR! offline");
  });
});
