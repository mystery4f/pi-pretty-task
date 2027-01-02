/**
 * Settings is the only place the extension reads its environment: these tests
 * build the whole configuration from a plain object, and fail the way a load does.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  ADOPT_FOREGROUND_ENV,
  AGENT_DIR_ENV,
  DEFAULT_FOREGROUND_TIMEOUT_SECONDS,
  DEFAULT_MAX_RUNNING_TASKS,
  DEFAULT_OUTPUT_CAP_BYTES,
  DEFAULT_PANEL_HEIGHT_ROWS,
  DEFAULT_PANEL_POSITION,
  DEFAULT_RETENTION_DAYS,
  FOREGROUND_TIMEOUT_ENV,
  isReloadRequiredSetting,
  isSettingShadowedByEnv,
  MAX_FOREGROUND_TIMEOUT_SECONDS,
  MAX_RUNNING_TASKS_ENV,
  NOTIFY_ENV,
  OUTPUT_CAP_ENV,
  RETENTION_DAYS_ENV,
  readSettings,
  type Settings,
  type SettingsOptions,
  writeSettingsFile,
} from "../../src/config/settings.js";
import { PRETTY_TASK_SCHEMA_ID } from "../../src/config/settings-schema.js";
import { defaultShortcuts } from "../../src/tasks/base/shortcut.js";
import { MAX_TIMEOUT_MS } from "../../src/tasks/process/limits.js";
import {
  POSIX_SHELL_ENV,
  POSIX_SHELL_PATH_ENV,
  SHELL_ENV,
  SHELL_PATH_ENV,
} from "../../src/tasks/process/shell.js";
import {
  loadTemplates,
  templateConfigPaths,
  writeTemplateFile,
} from "../../src/tasks/process/templates.js";
import { visibleSettingKeys } from "../../src/ui/panel/settings-view.js";
import { TasksPanel } from "../../src/ui/panel/tasks-panel.js";
import { createHarness, plainTheme } from "../support/extension-harness.js";
import { makeTempDir } from "../support/processes.js";

/** Every `.ts` file under `src/`, as paths relative to the repository root. */
async function sourceFiles(): Promise<readonly string[]> {
  const root = fileURLToPath(new URL("../../src", import.meta.url));
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".ts"))
    .map((entry) => join(entry.parentPath, entry.name).slice(root.length + 1));
}

/**
 * A Windows environment that already has Git Bash, so a `win32` read resolves the
 * default bash from `env` instead of asking the machine it runs on: the first source
 * `findWindowsBash` consults is `EXEPATH`, otherwise a Linux runner finds nothing and
 * the read throws (ubuntu-latest, run 46610474448).
 */
const WIN_ENV = { EXEPATH: "C:\\Program Files\\Git\\bin" };

/** A settings directory the suite owns, so no test reads the machine's own file. */
const AGENT_DIR = "/work/agent";
const PROJECT_DIR = "/work/project";

/**
 * `readSettings` with directories the suite owns: a call that omits `agentDir` or
 * `projectDir` reads the machine's `~/.pi/agent/pretty-task.json` or the checkout's
 * `.pi/pretty-task.json` (a local `maxRunningTasks: 40` once turned the documented
 * default 20 into a failure).
 */
function readSettingsIn(options: SettingsOptions): Settings {
  return readSettings({ agentDir: AGENT_DIR, projectDir: PROJECT_DIR, ...options });
}

/**
 * Every call to `name` in `text`, with its argument text and the line it starts on:
 * a scan is the only thing that notices a call reading the machine's own state.
 */
function callsOf(
  text: string,
  name: string,
): Array<{ args: string; line: string; lineNumber: number }> {
  const found: Array<{ args: string; line: string; lineNumber: number }> = [];
  const needle = `${name}(`;
  for (let at = text.indexOf(needle); at >= 0; at = text.indexOf(needle, at + 1)) {
    const open = at + needle.length - 1;
    let depth = 0;
    let end = open;
    for (; end < text.length; end += 1) {
      if (text[end] === "(") depth += 1;
      else if (text[end] === ")") {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    const lineStart = text.lastIndexOf("\n", at) + 1;
    const lineEnd = text.indexOf("\n", at);
    found.push({
      args: text.slice(open, end + 1),
      line: text.slice(lineStart, lineEnd === -1 ? text.length : lineEnd),
      lineNumber: text.slice(0, at).split("\n").length,
    });
  }
  return found;
}

describe("settings", () => {
  it("builds the whole configuration from a plain object", () => {
    const settings = readSettings({
      env: {
        [OUTPUT_CAP_ENV]: "65536",
        [NOTIFY_ENV]: "off",
        [RETENTION_DAYS_ENV]: "30",
        [MAX_RUNNING_TASKS_ENV]: "4",
        [AGENT_DIR_ENV]: "/work/agent",
        [SHELL_ENV]: "bash",
        [SHELL_PATH_ENV]: "C:\\Program Files\\Git\\bin\\bash.exe",
      },
      projectDir: "/work/project",
      platform: "win32",
      probe: () => true,
    });
    expect(settings.outputCapBytes).toBe(65_536);
    expect(settings.notify).toBe(false);
    expect(settings.retentionDays).toBe(30);
    expect(settings.maxRunningTasks).toBe(4);
    expect(settings.shellPolicy).toEqual({
      name: "bash",
      executable: "C:\\Program Files\\Git\\bin\\bash.exe",
    });
    expect(settings.templatePaths).toEqual({
      projectFile: join("/work/project", ".pi", "pretty-task.json"),
      agentFile: join("/work/agent", "pretty-task.json"),
    });
  });

  it("falls back to the documented defaults for an environment that says nothing", () => {
    const settings = readSettingsIn({
      env: {},
      projectDir: "/work/project",
      platform: "linux",
      probe: () => true,
    });
    expect(settings.outputCapBytes).toBe(DEFAULT_OUTPUT_CAP_BYTES);
    expect(settings.notify).toBe(true);
    expect(settings.retentionDays).toBe(DEFAULT_RETENTION_DAYS);
    expect(settings.maxRunningTasks).toBe(DEFAULT_MAX_RUNNING_TASKS);
    expect(settings.panelHeight).toBe(DEFAULT_PANEL_HEIGHT_ROWS);
    expect(settings.panelPosition).toBe(DEFAULT_PANEL_POSITION);
    expect(settings.shellPolicy).toEqual({ name: "bash", executable: "/bin/bash" });
    expect(settings.templatePaths.agentFile).toBe(join("/work/agent", "pretty-task.json"));
  });

  it("resolves pi's own agent directory when the environment names none", () => {
    // The default path is pi's own contract, so this call reads the real home
    // directory on purpose — and asserts that path alone: a value asserted here
    // would be whatever the machine's own agent file holds.
    const empty = { env: {}, platform: "linux", probe: () => true } as const;
    const settings = readSettings(empty); // machine: the default agent directory
    expect(settings.templatePaths.agentFile).toBe(
      join(homedir(), ".pi", "agent", "pretty-task.json"),
    );
  });

  it("keeps every call off the machine's own settings files", async () => {
    // A call without `agentDir` or `projectDir` reads the machine's
    // `~/.pi/agent/pretty-task.json` or the checkout's `.pi/pretty-task.json`: a
    // local foreground timeout or `maxRunningTasks` once changed a documented default.
    // `readSettingsIn` supplies directories of its own; a call that needs the real
    // home path says `// machine:` and asserts no value that file could set.
    const root = fileURLToPath(new URL("..", import.meta.url));
    const entries = await readdir(root, { recursive: true, withFileTypes: true });
    const offenders: string[] = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".ts")) continue;
      const file = join(entry.parentPath, entry.name);
      const text = await readFile(file, "utf8");
      for (const call of callsOf(text, "readSettings")) {
        const ownsAgentDir =
          call.args.includes("agentDir") ||
          call.args.includes("AGENT_DIR_ENV") ||
          call.args.includes(AGENT_DIR_ENV);
        const ownsProjectDir = call.args.includes("projectDir");
        if ((ownsAgentDir && ownsProjectDir) || call.line.includes("// machine:")) continue;
        offenders.push(`${file.slice(root.length)}:${call.lineNumber}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("expands a home-relative agent directory", () => {
    const settings = readSettings({
      env: { [AGENT_DIR_ENV]: "~/settings" },
      projectDir: "/work/project",
      platform: "linux",
      probe: () => true,
    });
    expect(settings.templatePaths.agentFile).toBe(join(homedir(), "settings", "pretty-task.json"));
  });

  it("accepts on and off for the notification toggle", () => {
    expect(
      readSettingsIn({ env: { [NOTIFY_ENV]: "on" }, platform: "linux", probe: () => true }).notify,
    ).toBe(true);
    expect(
      readSettingsIn({ env: { [NOTIFY_ENV]: "off" }, platform: "linux", probe: () => true }).notify,
    ).toBe(false);
  });

  it("names the key and what it received for a notification value it cannot honour", () => {
    let message = "";
    try {
      readSettingsIn({ env: { [NOTIFY_ENV]: "yes" }, platform: "linux", probe: () => true });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain(NOTIFY_ENV);
    expect(message).toContain("on, off");
    expect(message).toContain('does not accept "yes"');
  });

  it("refuses an empty notification value instead of reading it as the default", () => {
    expect(() =>
      readSettingsIn({ env: { [NOTIFY_ENV]: "" }, platform: "linux", probe: () => true }),
    ).toThrow(/PI_PRETTY_TASK_NOTIFY does not accept ""/);
  });

  it("refuses a PI_PRETTY_TASK_ key this version does not read", () => {
    expect(() =>
      readSettingsIn({
        env: { PI_PRETTY_TASK_NOTIFYY: "on" },
        platform: "linux",
        probe: () => true,
      }),
    ).toThrow(/PI_PRETTY_TASK_NOTIFYY is not a key this version reads/);
  });

  it("leaves the other platform's shell keys refused, not silently dropped", () => {
    expect(() =>
      readSettingsIn({ env: { [POSIX_SHELL_ENV]: "bash" }, platform: "win32", probe: () => true }),
    ).toThrow(/PI_PRETTY_TASK_POSIX_SHELL does not apply on win32/);
  });

  it("keeps process.env to Settings, so a caller can pass any environment", async () => {
    // Reading a key straight from `process.env` anywhere else is how a test ends up
    // mutating the real environment; `process.env` as a value is fine, a key is not.
    const offenders: string[] = [];
    for (const file of await sourceFiles()) {
      if (file === join("tasks", "base", "settings.ts")) continue;
      const text = await readFile(
        fileURLToPath(new URL(`../../src/${file}`, import.meta.url)),
        "utf8",
      );
      if (/process\.env[.[]/.test(text)) offenders.push(file);
    }
    expect(offenders).toEqual([]);
  });

  it("fails the extension load, not the first task, when a key cannot be honoured", () => {
    expect(() =>
      createHarness(
        { cwd: ".", sessionId: "session-bad-setting" },
        { env: { [NOTIFY_ENV]: "yes" } },
      ),
    ).toThrow(/PI_PRETTY_TASK_NOTIFY does not accept "yes"; it is one of: on, off/);
    expect(() =>
      createHarness({ cwd: ".", sessionId: "session-typo" }, { env: { [OUTPUT_CAP_ENV]: "lots" } }),
    ).toThrow(
      /PI_PRETTY_TASK_OUTPUT_CAP_BYTES must be a positive whole number of bytes; received "lots"/,
    );
  });

  it("caps running process tasks at twenty unless the environment says otherwise", () => {
    // `docs/scope-v1.md` promises at most 20 running tasks; the number lives in
    // one place and the key can move it, the way the other limits do.
    expect(DEFAULT_MAX_RUNNING_TASKS).toBe(20);
    expect(readSettingsIn({ env: {}, platform: "linux", probe: () => true }).maxRunningTasks).toBe(
      20,
    );
    expect(
      readSettingsIn({
        env: { [MAX_RUNNING_TASKS_ENV]: "3" },
        platform: "linux",
        probe: () => true,
      }).maxRunningTasks,
    ).toBe(3);
  });

  it("refuses a running-task cap that is not a positive whole number of tasks", () => {
    // `0` would refuse every start, `1.5` would round into a cap nobody asked
    // for, and `lots` is `NaN`, which compares false against every count: the
    // limit would never be reached and the promised 20 would silently be gone.
    for (const raw of ["0", "-2", "1.5", "lots", ""]) {
      expect(() =>
        readSettingsIn({
          env: { [MAX_RUNNING_TASKS_ENV]: raw },
          platform: "linux",
          probe: () => true,
        }),
      ).toThrow(
        /PI_PRETTY_TASK_MAX_RUNNING_TASKS must be a positive whole number of tasks; received/,
      );
    }
    expect(() =>
      readSettingsIn({
        env: { [MAX_RUNNING_TASKS_ENV]: "lots" },
        platform: "linux",
        probe: () => true,
      }),
    ).toThrow(/received "lots"/);
  });

  it("keeps the retention window at seven days for an environment that says nothing", () => {
    const settings = readSettingsIn({ env: {}, platform: "linux", probe: () => true });
    expect(settings.retentionDays).toBe(DEFAULT_RETENTION_DAYS);
    expect(DEFAULT_RETENTION_DAYS).toBe(7);
  });

  it("refuses a retention window that is not a positive whole number of days", () => {
    // `0` is not "off" and a fraction is not a window: either would turn a typo
    // into a sweep that deletes yesterday's sessions or into no cap at all.
    for (const raw of ["0", "-3", "1.5", "week", ""]) {
      expect(() =>
        readSettingsIn({
          env: { [RETENTION_DAYS_ENV]: raw },
          platform: "linux",
          probe: () => true,
        }),
      ).toThrow(/PI_PRETTY_TASK_RETENTION_DAYS must be a positive whole number of days; received/);
    }
    expect(() =>
      readSettingsIn({
        env: { [RETENTION_DAYS_ENV]: "1.5" },
        platform: "linux",
        probe: () => true,
      }),
    ).toThrow(/received "1.5"/);
  });
});

describe("foreground takeover", () => {
  it("stays off until the environment turns it on", async () => {
    // The machine running the suite may hold a ~/.pi/agent/pretty-task.json with a
    // foreground timeout; read from an empty temp directory so "nothing configured"
    // really means the default.
    const dir = await makeTempDir();
    cleanup.push(dir.dispose);
    const settings = readSettings({
      env: {},
      projectDir: join(dir.path, "project"),
      agentDir: join(dir.path, "agent"),
      platform: "linux",
      probe: () => true,
    });
    expect(settings.adoptForeground).toBe(false);
    expect(settings.foregroundTimeoutMs).toBe(DEFAULT_FOREGROUND_TIMEOUT_SECONDS * 1_000);
    expect(DEFAULT_FOREGROUND_TIMEOUT_SECONDS).toBe(0);
  });

  it("reads both values from the environment", () => {
    const settings = readSettingsIn({
      env: { [ADOPT_FOREGROUND_ENV]: "on", [FOREGROUND_TIMEOUT_ENV]: "90" },
      platform: "linux",
      probe: () => true,
    });
    expect(settings.adoptForeground).toBe(true);
    expect(settings.foregroundTimeoutMs).toBe(90_000);
  });

  it("refuses a takeover value that is not one of the two words", () => {
    // A typo such as `true` must not quietly take over pi's shell tools: the
    // takeover changes how every command runs, so it has to be asked for.
    for (const raw of ["true", "ON ", "1", "yes", ""]) {
      expect(() =>
        readSettingsIn({
          env: { [ADOPT_FOREGROUND_ENV]: raw },
          platform: "linux",
          probe: () => true,
        }),
      ).toThrow(/PI_PRETTY_TASK_ADOPT_FOREGROUND does not accept/);
    }
  });

  it("refuses a timeout that is not whole seconds, and keeps 0 for off", () => {
    expect(
      readSettingsIn({
        env: { [FOREGROUND_TIMEOUT_ENV]: "0" },
        platform: "linux",
        probe: () => true,
      }).foregroundTimeoutMs,
    ).toBe(0);
    for (const raw of ["-5", "1.5", "minute", ""]) {
      expect(() =>
        readSettingsIn({
          env: { [FOREGROUND_TIMEOUT_ENV]: raw },
          platform: "linux",
          probe: () => true,
        }),
      ).toThrow(/PI_PRETTY_TASK_FOREGROUND_TIMEOUT must be a whole number of seconds/);
    }
  });

  it("refuses a timeout longer than setTimeout can count", () => {
    // Past the engine's ceiling the timer fires at once, which would turn "detach
    // after N minutes" into "detach every command immediately".
    expect(MAX_FOREGROUND_TIMEOUT_SECONDS).toBe(Math.floor(MAX_TIMEOUT_MS / 1000));
    expect(
      readSettingsIn({
        env: { [FOREGROUND_TIMEOUT_ENV]: String(MAX_FOREGROUND_TIMEOUT_SECONDS) },
        platform: "linux",
        probe: () => true,
      }).foregroundTimeoutMs,
    ).toBe(MAX_FOREGROUND_TIMEOUT_SECONDS * 1000);
    expect(() =>
      readSettingsIn({
        env: { [FOREGROUND_TIMEOUT_ENV]: String(MAX_FOREGROUND_TIMEOUT_SECONDS + 1) },
        platform: "linux",
        probe: () => true,
      }),
    ).toThrow(/no larger than/);
  });
});

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanup.length > 0) await cleanup.pop()?.();
});

async function writeJson(filePath: string, value: unknown): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

describe("four-layer settings precedence and file validation (ADR-0029)", () => {
  it("merges all 10 settings across env > project > agent > default with exact provenance", async () => {
    const dir = await makeTempDir();
    cleanup.push(dir.dispose);
    const projectDir = join(dir.path, "project");
    const agentDir = join(dir.path, "agent");
    const paths = templateConfigPaths(projectDir, agentDir);

    // Layer 4: default (no files, no env)
    const winDefault = readSettings({
      env: { ...WIN_ENV },
      projectDir,
      agentDir,
      platform: "win32",
      probe: () => true,
    });
    expect(winDefault.outputCapBytes).toBe(DEFAULT_OUTPUT_CAP_BYTES);
    expect(winDefault.maxRunningTasks).toBe(DEFAULT_MAX_RUNNING_TASKS);
    expect(winDefault.notify).toBe(true);
    expect(winDefault.retentionDays).toBe(DEFAULT_RETENTION_DAYS);
    expect(winDefault.adoptForeground).toBe(false);
    expect(winDefault.foregroundTimeoutSeconds).toBe(DEFAULT_FOREGROUND_TIMEOUT_SECONDS);
    expect(winDefault.panelHeight).toBe(DEFAULT_PANEL_HEIGHT_ROWS);
    expect(winDefault.panelPosition).toBe(DEFAULT_PANEL_POSITION);
    expect(winDefault.shellPolicy.name).toBe("bash");
    expect(winDefault.sources.outputCapBytes).toBe("default");
    expect(winDefault.sources.shell).toBe("default");
    expect(winDefault.sources.shellPath).toBe("default");

    // Layer 3: agent pretty-task.json sets all 8 Windows keys
    await writeJson(paths.agentFile, {
      settings: {
        outputCapBytes: 1024,
        maxRunningTasks: 5,
        notify: "off",
        retentionDays: 14,
        adoptForeground: "on",
        foregroundTimeoutSeconds: 30,
        shell: "cmd",
        shellPath: "C:\\Windows\\System32\\cmd.exe",
      },
    });
    const fromAgent = readSettings({
      env: { ...WIN_ENV },
      projectDir,
      agentDir,
      platform: "win32",
      probe: () => true,
    });
    expect(fromAgent.outputCapBytes).toBe(1024);
    expect(fromAgent.maxRunningTasks).toBe(5);
    expect(fromAgent.notify).toBe(false);
    expect(fromAgent.retentionDays).toBe(14);
    expect(fromAgent.adoptForeground).toBe(true);
    expect(fromAgent.foregroundTimeoutSeconds).toBe(30);
    expect(fromAgent.shellPolicy).toEqual({
      name: "cmd",
      executable: "C:\\Windows\\System32\\cmd.exe",
    });
    for (const key of [
      "outputCapBytes",
      "maxRunningTasks",
      "notify",
      "retentionDays",
      "adoptForeground",
      "foregroundTimeoutSeconds",
      "shell",
      "shellPath",
    ] as const) {
      expect(fromAgent.sources[key]).toBe("agent");
    }

    // Layer 2: project .pi/pretty-task.json overrides a subset and the shell pair
    await writeJson(paths.projectFile, {
      settings: {
        outputCapBytes: 2048,
        maxRunningTasks: 8,
        notify: "on",
        retentionDays: 21,
        adoptForeground: "off",
        foregroundTimeoutSeconds: 60,
        shell: "bash",
        shellPath: "C:\\Git\\bin\\bash.exe",
      },
    });
    const fromProject = readSettings({
      env: { ...WIN_ENV },
      projectDir,
      agentDir,
      platform: "win32",
      probe: () => true,
    });
    expect(fromProject.outputCapBytes).toBe(2048);
    expect(fromProject.maxRunningTasks).toBe(8);
    expect(fromProject.notify).toBe(true);
    expect(fromProject.retentionDays).toBe(21);
    expect(fromProject.adoptForeground).toBe(false);
    expect(fromProject.foregroundTimeoutSeconds).toBe(60);
    expect(fromProject.shellPolicy).toEqual({
      name: "bash",
      executable: "C:\\Git\\bin\\bash.exe",
    });
    for (const key of [
      "outputCapBytes",
      "maxRunningTasks",
      "notify",
      "retentionDays",
      "adoptForeground",
      "foregroundTimeoutSeconds",
      "shell",
      "shellPath",
    ] as const) {
      expect(fromProject.sources[key]).toBe("project");
    }

    // Layer 1: process.env overrides everything above it
    const fromEnv = readSettings({
      env: {
        [OUTPUT_CAP_ENV]: "4096",
        [MAX_RUNNING_TASKS_ENV]: "12",
        [NOTIFY_ENV]: "off",
        [RETENTION_DAYS_ENV]: "30",
        [ADOPT_FOREGROUND_ENV]: "on",
        [FOREGROUND_TIMEOUT_ENV]: "120",
        [SHELL_ENV]: "cmd",
        [SHELL_PATH_ENV]: "D:\\Tools\\cmd.exe",
      },
      projectDir,
      agentDir,
      platform: "win32",
      probe: () => true,
    });
    expect(fromEnv.outputCapBytes).toBe(4096);
    expect(fromEnv.maxRunningTasks).toBe(12);
    expect(fromEnv.notify).toBe(false);
    expect(fromEnv.retentionDays).toBe(30);
    expect(fromEnv.adoptForeground).toBe(true);
    expect(fromEnv.foregroundTimeoutSeconds).toBe(120);
    expect(fromEnv.shellPolicy).toEqual({ name: "cmd", executable: "D:\\Tools\\cmd.exe" });
    for (const key of [
      "outputCapBytes",
      "maxRunningTasks",
      "notify",
      "retentionDays",
      "adoptForeground",
      "foregroundTimeoutSeconds",
      "shell",
      "shellPath",
    ] as const) {
      expect(fromEnv.sources[key]).toBe("env");
      expect(isSettingShadowedByEnv(key, fromEnv)).toBe(true);
    }

    // POSIX shell pair (posixShell + posixShellPath) across all 4 layers
    const posixDir = await makeTempDir();
    cleanup.push(posixDir.dispose);
    const posixProject = join(posixDir.path, "project");
    const posixAgent = join(posixDir.path, "agent");
    const posixPaths = templateConfigPaths(posixProject, posixAgent);

    const posixDefault = readSettings({
      env: {},
      projectDir: posixProject,
      agentDir: posixAgent,
      platform: "linux",
      probe: () => true,
    });
    expect(posixDefault.shellPolicy.name).toBe("bash");
    expect(posixDefault.sources.posixShell).toBe("default");
    expect(posixDefault.sources.posixShellPath).toBe("default");

    await writeJson(posixPaths.agentFile, {
      settings: {
        posixShell: "sh",
        posixShellPath: "/bin/sh",
      },
    });
    const posixFromAgent = readSettings({
      env: {},
      projectDir: posixProject,
      agentDir: posixAgent,
      platform: "linux",
      probe: () => true,
    });
    expect(posixFromAgent.shellPolicy).toEqual({ name: "sh", executable: "/bin/sh" });
    expect(posixFromAgent.sources.posixShell).toBe("agent");
    expect(posixFromAgent.sources.posixShellPath).toBe("agent");

    await writeJson(posixPaths.projectFile, {
      settings: {
        posixShell: "bash",
        posixShellPath: "/usr/local/bin/bash",
      },
    });
    const posixFromProject = readSettings({
      env: {},
      projectDir: posixProject,
      agentDir: posixAgent,
      platform: "linux",
      probe: () => true,
    });
    expect(posixFromProject.shellPolicy).toEqual({
      name: "bash",
      executable: "/usr/local/bin/bash",
    });
    expect(posixFromProject.sources.posixShell).toBe("project");
    expect(posixFromProject.sources.posixShellPath).toBe("project");

    const posixFromEnv = readSettings({
      env: {
        [POSIX_SHELL_ENV]: "sh",
        [POSIX_SHELL_PATH_ENV]: "/custom/sh",
      },
      projectDir: posixProject,
      agentDir: posixAgent,
      platform: "linux",
      probe: () => true,
    });
    expect(posixFromEnv.shellPolicy).toEqual({ name: "sh", executable: "/custom/sh" });
    expect(posixFromEnv.sources.posixShell).toBe("env");
    expect(posixFromEnv.sources.posixShellPath).toBe("env");
  });

  it("treats (shell, shellPath) as an atomic per-layer pair and refuses cross-layer unpaired paths", async () => {
    const dir = await makeTempDir();
    cleanup.push(dir.dispose);
    const projectDir = join(dir.path, "project");
    const agentDir = join(dir.path, "agent");
    const paths = templateConfigPaths(projectDir, agentDir);

    // Agent sets shell + shellPath; project sets ONLY shell: "cmd" (no shellPath).
    // Project wins the whole pair, so agent's bash.exe path is NOT inherited into cmd!
    await writeJson(paths.agentFile, {
      settings: {
        shell: "bash",
        shellPath: "C:\\Git\\bin\\bash.exe",
      },
    });
    await writeJson(paths.projectFile, {
      settings: {
        shell: "cmd",
      },
    });
    const resolved = readSettings({
      env: { ComSpec: "C:\\Windows\\System32\\cmd.exe" },
      projectDir,
      agentDir,
      platform: "win32",
      probe: () => true,
    });
    expect(resolved.shellPolicy).toEqual({
      name: "cmd",
      executable: "C:\\Windows\\System32\\cmd.exe",
    });
    expect(resolved.sources.shell).toBe("project");
    expect(resolved.sources.shellPath).toBe("default");
    expect(resolved.effective.shellPath).toBeUndefined();

    // When env sets PI_PRETTY_TASK_SHELL without PI_PRETTY_TASK_SHELL_PATH, env wins the
    // whole pair and shadows shellPath in files as well.
    const envWinsPair = readSettings({
      env: {
        [SHELL_ENV]: "bash",
        EXEPATH: "C:\\Program Files\\Git\\bin",
      },
      projectDir,
      agentDir,
      platform: "win32",
      probe: () => true,
    });
    expect(envWinsPair.sources.shell).toBe("env");
    expect(envWinsPair.sources.shellPath).toBe("default");
    expect(isSettingShadowedByEnv("shellPath", envWinsPair)).toBe(true);

    // Project sets shellPath WITHOUT shell in project file (even though agent has shell): refused!
    await writeJson(paths.projectFile, {
      settings: {
        shellPath: "C:\\Git\\bin\\bash.exe",
      },
    });
    expect(() =>
      readSettings({
        env: { ...WIN_ENV },
        projectDir,
        agentDir,
        platform: "win32",
        probe: () => true,
      }),
    ).toThrow(/settings\.shellPath is set without settings\.shell/);

    // Env sets PI_PRETTY_TASK_SHELL_PATH without PI_PRETTY_TASK_SHELL (even though agent has shell): refused!
    await writeJson(paths.projectFile, {});
    expect(() =>
      readSettings({
        env: { [SHELL_PATH_ENV]: "C:\\Git\\bin\\bash.exe" },
        projectDir,
        agentDir,
        platform: "win32",
        probe: () => true,
      }),
    ).toThrow(/PI_PRETTY_TASK_SHELL_PATH is set without PI_PRETTY_TASK_SHELL/);
  });

  it("refuses a Windows shellPath that is not an existing file", async () => {
    const dir = await makeTempDir();
    cleanup.push(dir.dispose);
    const projectDir = join(dir.path, "project");
    const agentDir = join(dir.path, "agent");
    const paths = templateConfigPaths(projectDir, agentDir);
    const probe = (candidate: string) => !candidate.endsWith("bsh.exe");

    await writeJson(paths.agentFile, {
      settings: { shell: "bash", shellPath: "C:\\Git\\bin\\bsh.exe" },
    });
    expect(() =>
      readSettings({ env: { ...WIN_ENV }, projectDir, agentDir, platform: "win32", probe }),
    ).toThrow(/settings\.shellPath must be an existing file.*bsh/);

    await writeJson(paths.agentFile, {});
    expect(() =>
      readSettings({
        env: { ...WIN_ENV, [SHELL_ENV]: "bash", [SHELL_PATH_ENV]: "C:\\Git\\bin\\bsh.exe" },
        projectDir,
        agentDir,
        platform: "win32",
        probe,
      }),
    ).toThrow(/PI_PRETTY_TASK_SHELL_PATH must be an existing file.*bsh/);
  });

  it("refuses a shell the next load cannot resolve, leaving the file untouched", async () => {
    const dir = await makeTempDir();
    cleanup.push(dir.dispose);
    const projectDir = join(dir.path, "project");
    const agentDir = join(dir.path, "agent");
    const paths = templateConfigPaths(projectDir, agentDir);
    await writeJson(paths.projectFile, { settings: { outputCapBytes: 4096 } });
    const before = await readFile(paths.projectFile, "utf8");
    await expect(
      writeSettingsFile(
        paths.projectFile,
        { shell: "bash" },
        {
          platform: "win32",
          probe: () => false,
          run: () => undefined,
          env: { PATH: "C:\\nowhere" },
          projectDir,
          agentDir,
        },
      ),
    ).rejects.toThrow(/needs bash\.exe/);
    expect(await readFile(paths.projectFile, "utf8")).toBe(before);
  });

  it("refuses unknown keys, invalid types, out-of-range values, and foreign-platform shell keys in pretty-task.json", async () => {
    const dir = await makeTempDir();
    cleanup.push(dir.dispose);
    const projectDir = join(dir.path, "project");
    const agentDir = join(dir.path, "agent");
    const paths = templateConfigPaths(projectDir, agentDir);

    // An unknown top-level key is skipped with a warning, not taken as a broken file
    // (ADR-0029, 修订 2026-12-07): a mistyped name must not cost every task tool.
    await writeJson(paths.projectFile, { unknownTop: {} });
    const warned = readSettings({
      env: {},
      projectDir,
      agentDir,
      platform: "linux",
      probe: () => true,
    });
    expect(warned.warnings.join("\n")).toMatch(/unsupported field "unknownTop" was ignored/);

    // A shape error still fails: the file itself is wrong, not one name in it.
    await writeJson(paths.projectFile, { settings: [] });
    expect(() =>
      readSettings({ env: {}, projectDir, agentDir, platform: "linux", probe: () => true }),
    ).toThrow(/settings must be an object/);

    // An unknown key inside settings is skipped with a warning, and the rest of the
    // file still applies.
    await writeJson(paths.projectFile, { settings: { notifyy: "on", retentionDays: 3 } });
    const warnedSettings = readSettings({
      env: {},
      projectDir,
      agentDir,
      platform: "linux",
      probe: () => true,
    });
    expect(warnedSettings.warnings.join("\n")).toMatch(/settings\.notifyy was ignored/);
    expect(warnedSettings.retentionDays).toBe(3);

    // Invalid scalar values
    const badCases: ReadonlyArray<readonly [Record<string, unknown>, RegExp]> = [
      [{ outputCapBytes: 0 }, /settings\.outputCapBytes must be a positive whole number/],
      [{ outputCapBytes: "1024" }, /settings\.outputCapBytes must be a positive whole number/],
      [{ maxRunningTasks: -1 }, /settings\.maxRunningTasks must be a positive whole number/],
      [{ notify: true }, /settings\.notify does not accept true/],
      [{ retentionDays: 1.5 }, /settings\.retentionDays must be a positive whole number/],
      [{ adoptForeground: "yes" }, /settings\.adoptForeground does not accept "yes"/],
      [
        { foregroundTimeoutSeconds: -1 },
        /settings\.foregroundTimeoutSeconds must be a whole number of seconds/,
      ],
      [
        { foregroundTimeoutSeconds: MAX_FOREGROUND_TIMEOUT_SECONDS + 1 },
        /settings\.foregroundTimeoutSeconds must be a whole number of seconds/,
      ],
      [{ panelHeight: 9 }, /settings\.panelHeight must be a whole number from 10 to 60 rows/],
      [{ panelHeight: 61 }, /settings\.panelHeight must be a whole number from 10 to 60 rows/],
      [{ panelHeight: 20.5 }, /settings\.panelHeight must be a whole number from 10 to 60 rows/],
      [
        { panelPosition: "popup" },
        /settings\.panelPosition does not accept "popup"; it is one of: editor-slot, overlay/,
      ],
      [{ posixShell: "zsh" }, /settings\.posixShell does not accept "zsh"/],
      [
        { posixShell: "bash", posixShellPath: "relative/bash" },
        /settings\.posixShellPath must be an absolute path/,
      ],
    ];
    for (const [badSettings, pattern] of badCases) {
      await writeJson(paths.projectFile, { settings: badSettings });
      expect(() =>
        readSettings({ env: {}, projectDir, agentDir, platform: "linux", probe: () => true }),
      ).toThrow(pattern);
    }

    // Foreign-platform shell keys in JSON
    await writeJson(paths.projectFile, { settings: { shell: "bash" } });
    expect(() =>
      readSettings({ env: {}, projectDir, agentDir, platform: "linux", probe: () => true }),
    ).toThrow(/settings\.shell does not apply on linux/);

    await writeJson(paths.projectFile, { settings: { posixShell: "bash" } });
    expect(() =>
      readSettings({
        env: { ...WIN_ENV },
        projectDir,
        agentDir,
        platform: "win32",
        probe: () => true,
      }),
    ).toThrow(/settings\.posixShell does not apply on win32/);
  });

  it("writes panel settings, resizes immediately, and reopens only on a position change", async () => {
    const dir = await makeTempDir();
    cleanup.push(dir.dispose);
    const projectDir = join(dir.path, "project");
    const agentDir = join(dir.path, "agent");
    const paths = templateConfigPaths(projectDir, agentDir);
    const read = (): Settings =>
      readSettings({
        env: {},
        projectDir,
        agentDir,
        platform: "linux",
        probe: () => true,
      });
    let current = read();
    const reopened: Array<import("../../src/ui/panel/model.js").SettingsResumeState> = [];
    const source: import("../../src/ui/panel/tasks-panel.js").PanelSource = {
      shortcuts: defaultShortcuts("linux"),
      list: async () => [],
      tail: async () => undefined,
      stop: async () => undefined,
      settings: () => current,
      updateSettings: async (scope, patch) => {
        const target = scope === "project" ? paths.projectFile : paths.agentFile;
        await writeSettingsFile(target, patch, { platform: "linux", probe: () => true });
        current = read();
        return current;
      },
    };
    const makeResizablePanel = (
      resumeSettings?: import("../../src/ui/panel/model.js").SettingsResumeState,
    ): TasksPanel =>
      new TasksPanel({
        tui: { requestRender: () => undefined, terminal: { rows: 60 } },
        theme: plainTheme() as never,
        done: () => undefined,
        refreshMs: 0,
        source,
        ...(resumeSettings === undefined ? {} : { resumeSettings }),
        reopen: (state) => reopened.push(state),
      });
    const panel = makeResizablePanel();
    await panel.settle();
    panel.handleInput("s");
    await panel.settle();
    expect(panel.render(90)).toHaveLength(DEFAULT_PANEL_HEIGHT_ROWS);

    panel.settingsIndex = visibleSettingKeys(current).indexOf("panelHeight" as never);
    panel.activateSelectedSetting();
    panel.enterSettingsDraft("12");
    panel.commitSettingEdit();
    await panel.settle();
    expect(current.panelHeight).toBe(12);
    expect(panel.render(90)).toHaveLength(12);
    expect(reopened).toEqual([]);
    expect(panel.notice).toContain("settings.panelHeight = 12 rows");
    expect(panel.notice).toContain("active immediately");

    panel.settingsIndex = visibleSettingKeys(current).indexOf("panelHeight" as never);
    panel.activateSelectedSetting();
    panel.enterSettingsDraft("9");
    panel.commitSettingEdit();
    await panel.settle();
    expect(current.panelHeight).toBe(12);
    expect(panel.notice).toMatch(/settings\.panelHeight must be a whole number from 10 to 60 rows/);
    panel.cancelSettingEdit();

    panel.settingsTab = "panel";
    panel.settingsQuery = "position";
    panel.settingsIndex = 0;
    panel.activateSelectedSetting();
    await panel.settle();
    expect(current.panelPosition).toBe("overlay");
    expect(reopened).toHaveLength(1);
    const state = reopened[0];
    if (state === undefined) throw new Error("the position change did not request a reopen");
    expect(state).toEqual({
      settingsScope: "project",
      settingsTab: "panel",
      settingsQuery: "position",
      settingsIndex: 0,
    });

    const resumed = makeResizablePanel(state);
    await resumed.settle();
    expect(resumed.mode).toBe("settings");
    expect(resumed.settingsScope).toBe("project");
    expect(resumed.settingsTab).toBe("panel");
    expect(resumed.settingsQuery).toBe("position");
    expect(resumed.settingsIndex).toBe(0);
    expect(resumed.render(90)).toHaveLength(12);

    panel.settingsIndex = 0;
    panel.handleInput("\u001br");
    await panel.settle();
    expect(current.panelPosition).toBe(DEFAULT_PANEL_POSITION);
    expect(reopened).toHaveLength(2);
    expect(reopened[1]?.settingsTab).toBe("panel");
    expect(reopened[1]?.settingsQuery).toBe("position");
    const saved = JSON.parse(await readFile(paths.projectFile, "utf8")) as {
      settings?: Record<string, unknown>;
    };
    expect(saved.settings).toEqual({ panelHeight: 12 });
    panel.dispose();
    resumed.dispose();
  });

  it("preserves templates via writeAtomic and reflects provenance and reload boundaries in the TUI", async () => {
    const dir = await makeTempDir();
    cleanup.push(dir.dispose);
    const projectDir = join(dir.path, "project");
    const agentDir = join(dir.path, "agent");
    const paths = templateConfigPaths(projectDir, agentDir);

    const existingTemplates = {
      test: { command: "npm test", cwd: "packages/app", timeoutSeconds: 180 },
      lint: { command: "npm run lint" },
    };
    await writeJson(paths.projectFile, {
      templates: existingTemplates,
      settings: {
        maxRunningTasks: 10,
      },
    });
    await writeJson(paths.agentFile, {
      settings: {
        retentionDays: 14,
      },
    });

    let current = readSettings({
      env: { ...WIN_ENV, [NOTIFY_ENV]: "off" },
      projectDir,
      agentDir,
      platform: "win32",
      probe: () => true,
    });

    const panel = new TasksPanel({
      tui: { requestRender: () => undefined, terminal: { rows: 45 } },
      theme: {
        fg: (_c: string, t: string) => t,
        bg: (_c: string, t: string) => t,
        bold: (t: string) => t,
        italic: (t: string) => t,
        underline: (t: string) => t,
        inverse: (t: string) => t,
        strikethrough: (t: string) => t,
      } as never,
      done: () => undefined,
      refreshMs: 0,
      source: {
        shortcuts: defaultShortcuts(process.platform),
        list: async () => [],
        tail: async () => undefined,
        stop: async () => undefined,
        settings: () => current,
        updateSettings: async (scope, patch) => {
          const target = scope === "project" ? paths.projectFile : paths.agentFile;
          await writeSettingsFile(target, patch, { platform: "win32", probe: () => true });
          current = readSettings({
            env: { ...WIN_ENV, [NOTIFY_ENV]: "off" },
            projectDir,
            agentDir,
            platform: "win32",
            probe: () => true,
          });
          return current;
        },
      },
    });
    await panel.settle();

    // Press `s` from the list to enter settings mode
    panel.handleInput("s");
    await panel.settle();
    expect(panel.mode).toBe("settings");

    // A group heading is drawn, never landed on: the cursor distance between two rows
    // is the distance between their positions in the key list (ADR-0039).
    const keys = visibleSettingKeys(current);
    const pressTo = async (key: string): Promise<void> => {
      const target = keys.indexOf(key as never);
      while (panel.settingsIndex < target) panel.handleInput("\u001b[B");
      while (panel.settingsIndex > target) panel.handleInput("\u001b[A");
      await panel.settle();
    };
    // 106 columns is the README's panel width: a warning that only fits wider is one a
    // reader never sees in full.
    const initialScreen = panel.render(106).join("\n");
    // Provenance badges for all four sources are rendered
    // The value column is colour-coded by provenance, and the selected row's
    // description spells out where its value comes from (ADR-0047).
    expect(initialScreen).toContain("from default");
    // The selected row's description says whether the change is live or needs /reload.
    expect(initialScreen).toContain("applies immediately");
    expect(isReloadRequiredSetting("adoptForeground")).toBe(true);
    expect(isReloadRequiredSetting("retentionDays")).toBe(true);
    expect(isReloadRequiredSetting("maxRunningTasks")).toBe(false);
    // The env badge sits on the row; the selected row's detail names the variable.
    // Move the cursor to `notify`: only the selected row prints its detail line
    await pressTo("notify");
    await panel.settle();
    const notifyScreen = panel.render(106).join("\n");
    expect(notifyScreen).toContain("from env (PI_PRETTY_TASK_NOTIFY)");
    expect(notifyScreen).toMatch(
      /⚠ PI_PRETTY_TASK_NOTIFY is set in process\.env: project edits save but stay inactive\./,
    );

    // A reload-only key says so in its detail line when it is selected.
    await pressTo("shortcuts.tasks");
    await panel.settle();
    expect(panel.render(106).join("\n")).toContain("applies after /reload");

    // Then to `adoptForeground`
    await pressTo("adoptForeground");
    // Press Enter to toggle adoptForeground from "off" to "on" in project scope
    panel.handleInput("\r");
    await panel.settle();

    expect(current.adoptForeground).toBe(true);
    expect(current.sources.adoptForeground).toBe("project");
    expect(panel.notice).toContain("requires /reload");

    // Verify project file on disk still contains the exact `templates` object alongside updated `settings`
    const savedProjectJson = JSON.parse(await readFile(paths.projectFile, "utf8")) as {
      templates: unknown;
      settings: Record<string, unknown>;
    };
    expect(savedProjectJson.templates).toEqual(existingTemplates);
    expect(savedProjectJson.settings).toEqual({
      maxRunningTasks: 10,
      adoptForeground: "on",
    });

    // Move up to `maxRunningTasks` and press alt+r to reset it in the project file;
    // it falls back to default (20) while `templates` remains intact
    await pressTo("maxRunningTasks");
    panel.handleInput("\u001br");
    await panel.settle();

    expect(current.maxRunningTasks).toBe(DEFAULT_MAX_RUNNING_TASKS);
    expect(current.sources.maxRunningTasks).toBe("default");
    expect(panel.notice).toContain("active immediately");

    const afterClearJson = JSON.parse(await readFile(paths.projectFile, "utf8")) as {
      templates: unknown;
      settings: Record<string, unknown>;
    };
    expect(afterClearJson.templates).toEqual(existingTemplates);
    expect(afterClearJson.settings).toEqual({
      adoptForeground: "on",
    });

    // Press `←` to return to the list
    panel.handleInput("\u001b[D");
    expect(panel.mode).toBe("list");
    panel.dispose();
  });

  it("writeTemplateFile keeps the settings block of the same file byte for byte", async () => {
    const dir = await makeTempDir();
    cleanup.push(dir.dispose);
    const filePath = join(dir.path, "project", ".pi", "pretty-task.json");
    // Written by hand, so the settings block carries a key order and a nesting the
    // writer would not produce itself: a re-serialised block would show up as a diff.
    await writeJson(filePath, {
      templates: { lint: { command: "npm run lint" } },
      settings: { maxRunningTasks: 10, notify: "off" },
    });
    const before = await readFile(filePath, "utf8");

    await writeTemplateFile(filePath, {
      name: "test",
      template: { command: "npm test", timeoutSeconds: 180 },
    });

    const after = await readFile(filePath, "utf8");
    // The hand-written file puts `templates` first, so the rewrite moves `settings` up:
    // compare the block by its content, not by where it sits.
    const settingsBlock = (text: string): string => {
      const start = text.indexOf('"settings"');
      return text.slice(start, text.indexOf("\n  }", start) + 4);
    };
    expect(settingsBlock(after)).toBe(settingsBlock(before));
    expect(JSON.parse(after).templates).toEqual({
      lint: { command: "npm run lint" },
      test: { command: "npm test", timeoutSeconds: 180 },
    });
  });

  it("writeTemplateFile refuses a name the file already has and removes only one that exists", async () => {
    const dir = await makeTempDir();
    cleanup.push(dir.dispose);
    const filePath = join(dir.path, "project", ".pi", "pretty-task.json");
    await writeJson(filePath, { templates: { lint: { command: "npm run lint" } } });

    // A panel save must not be able to replace a hand-written template through a typo.
    await expect(
      writeTemplateFile(filePath, { name: "lint", template: { command: "npm run lint:fix" } }),
    ).rejects.toThrow(/already exists/);
    expect(JSON.parse(await readFile(filePath, "utf8")).templates).toEqual({
      lint: { command: "npm run lint" },
    });

    await expect(writeTemplateFile(filePath, { name: "test" })).rejects.toThrow(
      /no template "test"/,
    );
    await writeTemplateFile(filePath, { name: "lint" });
    // Removing the last template empties the section, but the schema reference
    // this package stamps on every write stays (ADR-0079).
    expect(JSON.parse(await readFile(filePath, "utf8"))).toEqual({
      $schema: PRETTY_TASK_SCHEMA_ID,
    });
  });

  it("lists templates in the settings view and removes the one under the cursor with d", async () => {
    const dir = await makeTempDir();
    cleanup.push(dir.dispose);
    const projectDir = join(dir.path, "project");
    const agentDir = join(dir.path, "agent");
    const paths = templateConfigPaths(projectDir, agentDir);
    await writeJson(paths.projectFile, {
      settings: { maxRunningTasks: 10 },
      templates: {
        lint: { command: "npm run lint" },
        test: { command: "npm test" },
        deploy: { command: "npm run deploy -- --target staging --verbose --no-color" },
      },
    });

    const current = readSettings({
      env: { ...WIN_ENV, [NOTIFY_ENV]: "off" },
      projectDir,
      agentDir,
      platform: "win32",
      probe: () => true,
    });
    const panel = new TasksPanel({
      tui: { requestRender: () => undefined, terminal: { rows: 45 } },
      theme: plainTheme() as never,
      done: () => undefined,
      refreshMs: 0,
      source: {
        shortcuts: defaultShortcuts(process.platform),
        list: async () => [],
        tail: async () => undefined,
        stop: async () => undefined,
        settings: () => current,
        updateSettings: async () => current,
        templates: () => loadTemplates(templateConfigPaths(projectDir, agentDir)),
        updateTemplates: async (scope, patch) => {
          const target = scope === "project" ? paths.projectFile : paths.agentFile;
          await writeTemplateFile(target, patch);
          return loadTemplates(templateConfigPaths(projectDir, agentDir));
        },
      },
    });
    await panel.settle();
    panel.handleInput("s");
    await panel.settle();
    expect(panel.mode).toBe("settings");

    // The TEMPLATES tab names each template and its command; `Tab` walks to it (ADR-0047).
    while (panel.settingsTab !== "templates") panel.handleInput("\t");
    await panel.settle();
    expect(panel.settingsTab).toBe("templates");
    const screen = panel.render(106).join("\n");
    expect(screen).toContain("Templates");
    expect(screen).toContain("lint");
    expect(screen).toContain("npm run lint");
    expect(screen).toContain("test");
    expect(screen).toContain("npm test");
    // A command wider than its column is cut with an ellipsis rather than pushing the row.
    const deployRow = panel.render(80).find((line) => line.includes("deploy"));
    expect(deployRow).toContain("…");
    // ↓ walks the templates, and alt+r removes the one under the cursor from the target file.
    panel.handleInput("\u001b[B");
    panel.handleInput("\u001br");
    await panel.settle();
    const after = JSON.parse(await readFile(paths.projectFile, "utf8")) as {
      settings?: unknown;
      templates?: Record<string, unknown>;
    };
    expect(after.templates).toEqual({
      lint: { command: "npm run lint" },
      deploy: { command: "npm run deploy -- --target staging --verbose --no-color" },
    });
    expect(after.settings).toEqual({ maxRunningTasks: 10 });
    expect(panel.notice).toContain('removed "test"');
  });

  it("saves a process detail as a template with S and refuses a name the file already has", async () => {
    const dir = await makeTempDir();
    cleanup.push(dir.dispose);
    const projectDir = join(dir.path, "project");
    const agentDir = join(dir.path, "agent");
    const paths = templateConfigPaths(projectDir, agentDir);
    await writeJson(paths.projectFile, { templates: { build: { command: "npm run build" } } });
    const current = readSettings({
      env: { ...WIN_ENV, [NOTIFY_ENV]: "off" },
      projectDir,
      agentDir,
      platform: "win32",
      probe: () => true,
    });
    const panel = new TasksPanel({
      tui: { requestRender: () => undefined, terminal: { rows: 45 } },
      theme: plainTheme() as never,
      done: () => undefined,
      refreshMs: 0,
      source: {
        shortcuts: defaultShortcuts(process.platform),
        list: async () => [
          {
            task: {
              id: "deploy1",
              kind: "process",
              name: "deploy",
              status: "completed",
              createdAt: 1_000,
              updatedAt: 2_000,
              command: "npm run deploy",
              cwd: projectDir,
              outputPath: join(projectDir, ".pi", "tasks", "s", "deploy1.output"),
              outputBytes: 0,
            },
            elapsedMs: 1_000,
            outputBytes: 0,
          },
        ],
        tail: async () => undefined,
        stop: async () => undefined,
        settings: () => current,
        updateSettings: async () => current,
        templates: () => loadTemplates(templateConfigPaths(projectDir, agentDir)),
        updateTemplates: async (scope, patch) => {
          const target = scope === "project" ? paths.projectFile : paths.agentFile;
          await writeTemplateFile(target, patch);
          return loadTemplates(templateConfigPaths(projectDir, agentDir));
        },
      },
    });
    await panel.settle();
    panel.handleInput("\u001b[C");
    await panel.settle();
    expect(panel.mode).toBe("detail");
    expect(panel.detailRow()?.task.id).toBe("deploy1");

    // `S` writes the task's command under its id, without the absolute cwd it ran in.
    panel.handleInput("S");
    await panel.settle();
    const saved = JSON.parse(await readFile(paths.projectFile, "utf8")) as {
      templates?: Record<string, { command?: string; cwd?: string }>;
    };
    expect(saved.templates).toEqual({
      build: { command: "npm run build" },
      deploy1: { command: "npm run deploy" },
    });
    expect(saved.templates?.deploy1?.cwd).toBeUndefined();
    expect(panel.notice).toContain('saved "deploy1"');

    // A second press meets the name it just wrote and leaves the file alone.
    panel.handleInput("S");
    await panel.settle();
    expect(panel.notice).toContain("already exists");
    expect(JSON.parse(await readFile(paths.projectFile, "utf8"))).toEqual(saved);
  });

  it("tells a read-only source that templates cannot be saved", async () => {
    const dir = await makeTempDir();
    cleanup.push(dir.dispose);
    const projectDir = join(dir.path, "project");
    const agentDir = join(dir.path, "agent");
    const current = readSettings({
      env: { ...WIN_ENV, [NOTIFY_ENV]: "off" },
      projectDir,
      agentDir,
      platform: "win32",
      probe: () => true,
    });
    const panel = new TasksPanel({
      tui: { requestRender: () => undefined, terminal: { rows: 45 } },
      theme: plainTheme() as never,
      done: () => undefined,
      refreshMs: 0,
      source: {
        shortcuts: defaultShortcuts(process.platform),
        list: async () => [
          {
            task: {
              id: "build9",
              kind: "process",
              name: "build",
              status: "completed",
              createdAt: 1_000,
              updatedAt: 2_000,
              command: "npm run build",
              cwd: projectDir,
              outputPath: join(projectDir, ".pi", "tasks", "s", "build9.output"),
              outputBytes: 0,
            },
            elapsedMs: 1_000,
            outputBytes: 0,
          },
        ],
        tail: async () => undefined,
        stop: async () => undefined,
        settings: () => current,
        updateSettings: async () => current,
      },
    });
    await panel.settle();
    panel.handleInput("\u001b[C");
    await panel.settle();
    expect(panel.mode).toBe("detail");
    panel.handleInput("S");
    expect(panel.notice).toBe("Templates are read-only in this view.");
    expect(panel.notice).toBe("Templates are read-only in this view.");
    // Without a writer the settings view has no template row to walk onto.
    // Without a template writer the tab bar has no TEMPLATES entry, so `Tab` can never
    // reach one and the cursor stays on settings.
    panel.handleInput("s");
    await panel.settle();
    const tabsSeen = new Set<string>();
    for (let i = 0; i < 8; i += 1) {
      tabsSeen.add(panel.settingsTab);
      panel.handleInput("\t");
    }
    await panel.settle();
    expect(tabsSeen.has("templates")).toBe(false);
    expect(panel.settingsQuery).toBe("");
  });
  it("writeTemplateFile saves the command without the task's absolute cwd", async () => {
    const dir = await makeTempDir();
    cleanup.push(dir.dispose);
    const filePath = join(dir.path, "project", ".pi", "pretty-task.json");

    await writeTemplateFile(filePath, { name: "build", template: { command: "npm run build" } });

    expect(JSON.parse(await readFile(filePath, "utf8")).templates).toEqual({
      build: { command: "npm run build" },
    });
  });
});
