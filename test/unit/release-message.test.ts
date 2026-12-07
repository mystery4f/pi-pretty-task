import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ADOPT_FOREGROUND_ENV } from "../../src/tasks/base/settings.js";
import { defaultShortcutKeyIds } from "../../src/tasks/base/shortcut.js";
import {
  createHarness,
  type Harness,
  type HarnessOptions,
  resultText,
  type Turn,
} from "../support/extension-harness.js";
import { type FakeSupervisor, fakeSupervisor } from "../support/fake-supervisor.js";
import { makeTempDir, waitFor } from "../support/processes.js";

const RELEASE = defaultShortcutKeyIds(process.platform).release;

const disposers: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const dispose of disposers.splice(0).reverse()) await dispose();
});

interface FixtureOptions extends HarnessOptions {
  readonly isIdle?: boolean;
}

async function fixture(options: FixtureOptions = {}) {
  const dir = await makeTempDir();
  disposers.push(() => dir.dispose());
  const turn: Turn = {
    cwd: dir.path,
    sessionId: "session-release-message",
    isIdle: options.isIdle ?? false,
  };
  const fake = fakeSupervisor();
  const harness = createHarness(turn, {
    ...options,
    env: { ...process.env, [ADOPT_FOREGROUND_ENV]: "on" },
    projectDir: dir.path,
    agentDir: join(dir.path, "agent-settings"),
    supervise: fake.supervise,
  });
  await harness.startSession(turn);
  return { harness, turn, fake };
}

function startForeground(harness: Harness, turn: Turn, command = "sleep 60") {
  return harness.call("bash", { command }, turn);
}

function startBlocked(harness: Harness, turn: Turn, command: string) {
  return harness.call("pretty_task_bg_run", { command, wait: true }, turn);
}

async function waitForForeground(harness: Harness): Promise<void> {
  await waitFor("one foreground run", () => harness.controller.foreground.live().length === 1);
}

async function waitForBlocked(harness: Harness, count: number): Promise<void> {
  await waitFor("blocked calls", () => harness.controller.processTasks.blockedCount() === count);
}

async function startBackground(harness: Harness, turn: Turn): Promise<string> {
  const result = await harness.call("pretty_task_bg_run", { command: "sleep 60" }, turn);
  const details = result.details as { id?: unknown } | undefined;
  if (typeof details?.id !== "string") throw new Error("bg_run did not return a task id");
  return details.id;
}

async function waitForWaits(harness: Harness, count: number): Promise<void> {
  await waitFor("running waits", () => harness.controller.processTasks.waitCount() === count);
}

function detachedEntries(harness: Harness) {
  return harness.entries.filter((entry) => entry.customType === "task-detached");
}

describe("release shortcut with a steering message", () => {
  it("sends a steer message before releasing one foreground run and waits for it to queue", async () => {
    const events: string[] = [];
    const refs: { harness?: Harness } = {};
    const f = await fixture({
      editor: () => "Please read the output before waiting again.",
      pendingDelayMs: 30,
      onUserMessage: (message) => {
        events.push(`send:${message.content}`);
        events.push(`held:${String(refs.harness?.controller.foreground.live().length)}`);
      },
      onPending: () => events.push("pending"),
    });
    refs.harness = f.harness;
    const call = startForeground(f.harness, f.turn);
    await waitForForeground(f.harness);

    await f.harness.runShortcut(RELEASE, f.turn);
    await waitFor("the queued steer message", () => events.includes("pending"));
    const result = await call;
    events.push("release");

    expect(events).toEqual([
      "send:Please read the output before waiting again.",
      "held:1",
      "pending",
      "release",
    ]);
    expect(f.harness.userMessages).toHaveLength(1);
    expect(f.harness.userMessages[0]?.options.deliverAs).toBe("steer");
    expect(resultText(result)).toContain("moved to");
    expect(detachedEntries(f.harness).at(-1)).toMatchObject({
      customType: "task-detached",
      data: {
        id: expect.any(String),
        trigger: "shortcut",
        afterSeconds: expect.any(Number),
      },
    });
    expect(f.fake.processes[0]?.running.hasExited()).toBe(false);
  });

  it("releases one blocked bg_run wait after the steer message is queued", async () => {
    const events: string[] = [];
    const f = await fixture({
      editor: () => "Look at the log now.",
      pendingDelayMs: 30,
      onUserMessage: () => events.push("send"),
      onPending: () => events.push("pending"),
    });
    const call = startBlocked(f.harness, f.turn, "sleep 60");
    await waitForBlocked(f.harness, 1);

    await f.harness.runShortcut(RELEASE, f.turn);
    await waitFor("the queued steer message", () => events.includes("pending"));
    const result = await call;

    events.push("release");
    expect(resultText(result)).toContain("moved to");
    expect(result.details).toMatchObject({ stop: "released", waited: false });
    expect(f.harness.controller.processTasks.blockedCount()).toBe(0);
    expect(f.harness.userMessages[0]?.content).toBe("Look at the log now.");
    expect(events).toEqual(["send", "pending", "release"]);
    expect(detachedEntries(f.harness).at(-1)).toMatchObject({
      customType: "task-detached",
      data: { trigger: "shortcut", id: expect.any(String), afterSeconds: expect.any(Number) },
    });
  });

  it("releases one running bg_wait after the steer message is queued", async () => {
    const events: string[] = [];
    const f = await fixture({
      editor: () => "Read the output before waiting again.",
      pendingDelayMs: 30,
      onUserMessage: (message) => events.push(`send:${message.content}`),
      onPending: () => events.push("pending"),
    });
    const id = await startBackground(f.harness, f.turn);
    const call = f.harness.call("pretty_task_bg_wait", { ids: [id], timeoutSeconds: 60 }, f.turn);
    await waitForWaits(f.harness, 1);

    await f.harness.runShortcut(RELEASE, f.turn);
    await waitFor("the queued steer message", () => events.includes("pending"));
    const result = await call;

    expect(events).toEqual(["send:Read the output before waiting again.", "pending"]);
    expect(resultText(result)).toContain("The shortcut let this wait go");
    expect(resultText(result)).toContain("still running");
    expect(result.details).toMatchObject({ cancelled: true, waited: false });
    expect(f.harness.userMessages[0]?.options.deliverAs).toBe("steer");
    expect(f.harness.controller.processTasks.waitCount()).toBe(0);
    expect(f.fake.processes[0]?.running.hasExited()).toBe(false);
    expect(detachedEntries(f.harness)).toHaveLength(0);
  });

  it("treats Esc on a bg_wait as no release and no message", async () => {
    const f = await fixture({ editor: () => undefined });
    const id = await startBackground(f.harness, f.turn);
    const call = f.harness.call("pretty_task_bg_wait", { ids: [id], timeoutSeconds: 60 }, f.turn);
    await waitForWaits(f.harness, 1);

    await f.harness.runShortcut(RELEASE, f.turn);

    expect(f.harness.userMessages).toHaveLength(0);
    expect(f.harness.controller.processTasks.waitCount()).toBe(1);

    f.fake.processes[0]?.end(0);
    await call;
    expect(f.harness.controller.processTasks.waitCount()).toBe(0);
  });

  it("releases a bg_wait without sending for blank text", async () => {
    const f = await fixture({ editor: () => "   " });
    const id = await startBackground(f.harness, f.turn);
    const call = f.harness.call("pretty_task_bg_wait", { ids: [id], timeoutSeconds: 60 }, f.turn);
    await waitForWaits(f.harness, 1);

    await f.harness.runShortcut(RELEASE, f.turn);
    const result = await call;

    expect(f.harness.userMessages).toHaveLength(0);
    expect(resultText(result)).toContain("The shortcut let this wait go");
    expect(f.harness.controller.processTasks.waitCount()).toBe(0);
  });

  it("releases an idle foreground run before sending, and still sends the message", async () => {
    const seen: { heldAtSend?: number } = {};
    const refs: { harness?: Harness } = {};
    const f = await fixture({
      isIdle: true,
      editor: () => "Now check the output",
      onUserMessage: () => {
        seen.heldAtSend = refs.harness?.controller.foreground.live().length;
      },
    });
    refs.harness = f.harness;
    const call = startForeground(f.harness, { ...f.turn, isIdle: true });
    await waitForForeground(f.harness);

    await f.harness.runShortcut(RELEASE, { ...f.turn, isIdle: true });
    const result = await call;

    expect(seen.heldAtSend).toBe(0);
    expect(resultText(result)).toContain("moved to");
    expect(f.harness.userMessages).toHaveLength(1);
    expect(f.harness.userMessages[0]).toMatchObject({
      content: "Now check the output",
      options: { deliverAs: "steer" },
    });
  });

  it("treats Esc as no release and no message", async () => {
    const f = await fixture({ editor: () => undefined });
    const call = startForeground(f.harness, f.turn);
    await waitForForeground(f.harness);

    await f.harness.runShortcut(RELEASE, f.turn);

    expect(f.harness.userMessages).toHaveLength(0);
    expect(f.harness.editorTitles).toHaveLength(1);
    expect(f.harness.controller.foreground.live()).toHaveLength(1);
    expect(f.harness.notifications).toHaveLength(0);

    f.fake.processes[0]?.end(0);
    const result = await call;
    expect(resultText(result)).not.toContain("moved to");
  });

  it.each(["", "   ", "\n\t"])("releases without sending for blank text %j", async (text) => {
    const f = await fixture({ editor: () => text });
    const call = startForeground(f.harness, f.turn);
    await waitForForeground(f.harness);

    await f.harness.runShortcut(RELEASE, f.turn);
    const result = await call;

    expect(f.harness.userMessages).toHaveLength(0);
    expect(resultText(result)).toContain("moved to");
    expect(detachedEntries(f.harness)).toHaveLength(1);
  });

  it("sends non-blank text verbatim, including its whitespace", async () => {
    const content = "  first\nsecond  ";
    const f = await fixture({ editor: () => content });
    const call = startForeground(f.harness, f.turn);
    await waitForForeground(f.harness);

    await f.harness.runShortcut(RELEASE, f.turn);
    await call;

    expect(f.harness.userMessages[0]?.content).toBe(content);
  });

  it("notifies and opens no editor when nothing is waiting", async () => {
    const f = await fixture();

    await f.harness.runShortcut(RELEASE, f.turn);

    expect(f.harness.editorTitles).toHaveLength(0);
    expect(f.harness.userMessages).toHaveLength(0);
    expect(f.harness.notifications.at(-1)?.message).toMatch(/Nothing is waiting/);
  });

  it("notifies and opens no editor when several calls are waiting", async () => {
    const f = await fixture();
    const first = startBlocked(f.harness, f.turn, "sleep 60");
    const second = startBlocked(f.harness, f.turn, "sleep 61");
    await waitForBlocked(f.harness, 2);

    await f.harness.runShortcut(RELEASE, f.turn);

    expect(f.harness.editorTitles).toHaveLength(0);
    expect(f.harness.userMessages).toHaveLength(0);
    expect(f.harness.notifications.at(-1)?.message).toMatch(/2 calls are waiting/);

    for (const process of f.fake.processes) process.end(0);
    await Promise.all([first, second]);
  });

  it("throws without releasing when the steer message never queues", async () => {
    const f = await fixture({ editor: () => "one message", swallowUserMessages: true });
    const call = startForeground(f.harness, f.turn);
    await waitForForeground(f.harness);

    await expect(f.harness.runShortcut(RELEASE, f.turn)).rejects.toThrow(
      /not delivered within 100ms/,
    );

    expect(f.harness.userMessages).toHaveLength(1);
    expect(f.harness.userMessages[0]?.content).toBe("one message");
    expect(f.harness.controller.foreground.live()).toHaveLength(1);

    f.fake.processes[0]?.end(0);
    await call;
  });

  it("refuses to mix into a message that is already queued", async () => {
    const f = await fixture({ editor: () => "one message", pendingMessages: true });
    const call = startForeground(f.harness, f.turn);
    await waitForForeground(f.harness);

    await expect(f.harness.runShortcut(RELEASE, f.turn)).rejects.toThrow(/already queued/);

    expect(f.harness.userMessages).toHaveLength(0);
    expect(f.harness.controller.foreground.live()).toHaveLength(1);

    f.fake.processes[0]?.end(0);
    await call;
  });

  it("does not stack a second editor while the first is open", async () => {
    const editor: { resolve?: (value: string | undefined) => void } = {};
    const editorPromise = new Promise<string | undefined>((resolve) => {
      editor.resolve = resolve;
    });
    const f = await fixture({ editor: () => editorPromise });
    const call = startForeground(f.harness, f.turn);
    await waitForForeground(f.harness);

    const first = f.harness.runShortcut(RELEASE, f.turn);
    await waitFor("the open editor", () => f.harness.editorTitles.length === 1);
    await f.harness.runShortcut(RELEASE, f.turn);

    expect(f.harness.editorTitles).toHaveLength(1);
    editor.resolve?.("one message");
    await first;
    await call;

    expect(f.harness.userMessages).toHaveLength(1);
  });

  it("reports nothing when every waiting call ended while the editor was open", async () => {
    const refs: { harness?: Harness; fake?: FakeSupervisor } = {};
    const f = await fixture({
      editor: async () => {
        refs.fake?.processes[0]?.end(0);
        await waitFor(
          "the ended run",
          () => refs.harness?.controller.foreground.live().length === 0,
        );
        return "Too late";
      },
    });
    refs.harness = f.harness;
    refs.fake = f.fake;
    const call = startForeground(f.harness, f.turn);
    await waitForForeground(f.harness);

    await f.harness.runShortcut(RELEASE, f.turn);
    const result = await call;

    expect(resultText(result)).not.toContain("moved to");
    expect(f.harness.userMessages).toHaveLength(0);
    expect(f.harness.notifications.at(-1)?.message).toMatch(/Nothing is waiting/);
  });

  it("releases the new sole call when the old one ended while the editor was open", async () => {
    const refs: {
      harness?: Harness;
      fake?: FakeSupervisor;
      secondCall?: ReturnType<Harness["call"]>;
    } = {};
    const f = await fixture({
      editor: async () => {
        refs.fake?.processes[0]?.end(0);
        await waitFor(
          "the ended run",
          () => refs.harness?.controller.foreground.live().length === 0,
        );
        refs.secondCall = refs.harness?.call("bash", { command: "sleep 61" }, f.turn);
        await waitFor("the new run", () => refs.harness?.controller.foreground.live().length === 1);
        return "Message for the new call";
      },
    });
    refs.harness = f.harness;
    refs.fake = f.fake;
    const firstCall = startForeground(f.harness, f.turn);
    await waitForForeground(f.harness);

    await f.harness.runShortcut(RELEASE, f.turn);
    const firstResult = await firstCall;
    if (refs.secondCall === undefined) throw new Error("the editor did not start the second call");
    const secondResult = await refs.secondCall;

    expect(resultText(firstResult)).not.toContain("moved to");
    expect(resultText(secondResult)).toContain("moved to");
    expect(f.harness.userMessages[0]?.content).toBe("Message for the new call");
  });

  it("does not release when two calls are waiting after the editor closes", async () => {
    const refs: { harness?: Harness; fake?: FakeSupervisor } = {};
    const extra: Array<ReturnType<Harness["call"]>> = [];
    const f = await fixture({
      editor: async () => {
        refs.fake?.processes[0]?.end(0);
        await waitFor(
          "the ended run",
          () => refs.harness?.controller.foreground.live().length === 0,
        );
        if (refs.harness !== undefined) {
          extra.push(refs.harness.call("bash", { command: "sleep 61" }, f.turn));
          extra.push(refs.harness.call("bash", { command: "sleep 62" }, f.turn));
        }
        await waitFor(
          "two new runs",
          () => refs.harness?.controller.foreground.live().length === 2,
        );
        return "two messages";
      },
    });
    refs.harness = f.harness;
    refs.fake = f.fake;
    const firstCall = startForeground(f.harness, f.turn);
    await waitForForeground(f.harness);

    await f.harness.runShortcut(RELEASE, f.turn);
    await firstCall;

    expect(f.harness.userMessages).toHaveLength(0);
    expect(f.harness.notifications.at(-1)?.message).toMatch(/2 calls are waiting/);
    for (const process of f.fake.processes) process.end(0);
    await Promise.all(extra);
  });

  it("reports that the message was sent when the call ends just before release", async () => {
    const refs: { fake?: FakeSupervisor } = {};
    const f = await fixture({
      editor: () => "keep going",
      pendingDelayMs: 20,
      onUserMessage: () => {
        refs.fake?.processes[0]?.end(0);
      },
    });
    refs.fake = f.fake;
    const call = startForeground(f.harness, f.turn);
    await waitForForeground(f.harness);

    await f.harness.runShortcut(RELEASE, f.turn);
    const result = await call;

    expect(f.harness.userMessages).toHaveLength(1);
    expect(resultText(result)).not.toContain("moved to");
    expect(f.harness.notifications.at(-1)?.message).toMatch(/message was sent/i);
  });
});
