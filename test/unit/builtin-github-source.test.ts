import { execFile } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import {
  createGitHubWakeSource,
  GITHUB_POLL_INTERVAL_MS,
  parseGitHubNotifications,
  runGhCli,
} from "../../src/sources/builtin/github.js";

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return { ...actual, execFile: vi.fn() };
});

import type { WakeEventInput, WakeSource, WakeSourceContext } from "../../src/sources/contract.js";

interface Poll {
  readonly intervalMs: number;
  readonly tick: () => void | Promise<void>;
}

function makeContext(initialState?: unknown): {
  readonly ctx: WakeSourceContext;
  readonly polls: Poll[];
  readonly logs: string[];
  state(): unknown;
} {
  let state = initialState;
  const polls: Poll[] = [];
  const logs: string[] = [];
  const ctx: WakeSourceContext = {
    apiVersion: 1,
    now: () => 1_700_000_000_000,
    log: (message) => logs.push(message),
    notify: () => undefined,
    poll: (intervalMs, tick) => polls.push({ intervalMs, tick }),
    dir: "/tmp/pretty-task/github",
    state: {
      get: () => state,
      set: (value) => {
        state = value;
      },
    },
  };
  return { ctx, polls, logs, state: () => state };
}

const firstNotification = {
  id: "1",
  reason: "mention",
  updated_at: "2026-01-01T00:00:00Z",
  repository: { full_name: "acme/api" },
  subject: {
    title: "Fix the thing",
    type: "PullRequest",
    url: "https://api.github.com/repos/acme/api/pulls/1",
    latest_comment_url: "https://api.github.com/repos/acme/api/issues/comments/9",
  },
};

const secondNotification = {
  id: "2",
  reason: "review_requested",
  updated_at: "2026-01-01T00:01:00Z",
  repository: { full_name: "acme/web" },
  subject: {
    title: "Review this",
    type: "PullRequest",
    url: "https://api.github.com/repos/acme/web/pulls/2",
  },
};

const subscribedNotification = {
  id: "3",
  reason: "subscribed",
  updated_at: "2026-01-01T00:02:00Z",
  repository: { full_name: "acme/noise" },
  subject: { title: "Dependency update", type: "PullRequest" },
};

function notificationJson(...notifications: readonly unknown[]): string {
  return JSON.stringify([notifications]);
}

async function start(source: WakeSource, emit: (event: WakeEventInput) => void) {
  await Promise.resolve(source.watch(emit));
}

describe("built-in GitHub wake source", () => {
  it("records a cold-start baseline and reports only new or updated notifications", async () => {
    const events: WakeEventInput[] = [];
    let current = [firstNotification, subscribedNotification];
    const context = makeContext();
    const source = createGitHubWakeSource({
      runGh: async () => notificationJson(...current),
    })(context.ctx);

    await start(source, (event) => events.push(event));
    expect(events).toEqual([]);
    expect(context.polls).toHaveLength(1);
    expect(context.polls[0]?.intervalMs).toBe(GITHUB_POLL_INTERVAL_MS);
    expect(context.state()).toEqual({ seen: { "1": "2026-01-01T00:00:00Z" } });

    current = [firstNotification, secondNotification];
    await context.polls[0]?.tick();
    expect(events).toHaveLength(1);
    expect(events[0]?.key).toBe("github:notification:2:2026-01-01T00:01:00Z");
    expect(events[0]?.payload).toMatchObject({
      reason: "review_requested",
      repository: "acme/web",
      subject: { title: "Review this" },
    });

    await context.polls[0]?.tick();
    expect(events).toHaveLength(1);

    current = [firstNotification, { ...secondNotification, updated_at: "2026-01-01T00:03:00Z" }];
    await context.polls[0]?.tick();
    expect(events).toHaveLength(2);
    expect(events[1]?.key).toBe("github:notification:2:2026-01-01T00:03:00Z");
  });

  it("keeps the poll alive after a failed first check and logs the failure", async () => {
    let calls = 0;
    const context = makeContext();
    const source = createGitHubWakeSource({
      runGh: async () => {
        calls += 1;
        if (calls === 1) throw new Error("gh is not authenticated");
        return notificationJson(firstNotification);
      },
    })(context.ctx);

    await start(source, () => undefined);
    expect(context.logs).toContain("github wake source: gh is not authenticated");
    expect(context.polls).toHaveLength(1);

    await context.polls[0]?.tick();
    expect(context.state()).toEqual({ seen: { "1": "2026-01-01T00:00:00Z" } });
  });

  it("fetches a thread by numeric notification id and rejects any other key", async () => {
    const calls: string[][] = [];
    const context = makeContext();
    const source = createGitHubWakeSource({
      runGh: async (args) => {
        calls.push([...args]);
        return JSON.stringify({ id: 42 });
      },
    })(context.ctx);

    await expect(
      source.fetchDetail?.("github:notification:42:2026-01-01T00:00:00Z"),
    ).resolves.toEqual({ id: 42 });
    expect(calls).toEqual([["api", "notifications/threads/42"]]);
    await expect(source.fetchDetail?.("github:notification:42;rm -rf /:x")).rejects.toThrow(
      "not a GitHub notification key",
    );
    await expect(source.fetchDetail?.("42")).rejects.toThrow("not a GitHub notification key");
  });

  it("flattens paginated slurp output and skips subscribed notifications", () => {
    const parsed = parseGitHubNotifications(
      JSON.stringify([[firstNotification], [subscribedNotification, secondNotification]]),
    );
    expect(parsed.map((notification) => notification.id)).toEqual(["2", "1"]);
  });
});

describe("runGhCli transient retries", () => {
  it("retries transient failures with backoff and returns the eventual output", async () => {
    vi.useFakeTimers();
    try {
      const mockExec = vi.mocked(execFile);
      let calls = 0;
      mockExec.mockImplementation(((
        _file: string,
        _args: readonly string[],
        _options: unknown,
        callback: (error: Error | null, stdout: string, stderr: string) => void,
      ) => {
        calls += 1;
        if (calls < 3) callback(new Error("read ECONNRESET"), "", "read ECONNRESET");
        else callback(null, "ok\n", "");
        return undefined;
      }) as never);
      const pending = runGhCli(["api", "notifications"]);
      await vi.advanceTimersByTimeAsync(500);
      await vi.advanceTimersByTimeAsync(1500);
      await expect(pending).resolves.toBe("ok\n");
      expect(calls).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not retry a non-transient failure", async () => {
    const mockExec = vi.mocked(execFile);
    let calls = 0;
    mockExec.mockImplementation(((
      _file: string,
      _args: readonly string[],
      _options: unknown,
      callback: (error: Error | null, stdout: string, stderr: string) => void,
    ) => {
      calls += 1;
      callback(new Error("HTTP 404: Not Found"), "", "HTTP 404: Not Found");
      return undefined;
    }) as never);
    await expect(runGhCli(["api", "notifications"])).rejects.toThrow("HTTP 404");
    expect(calls).toBe(1);
  });
});
