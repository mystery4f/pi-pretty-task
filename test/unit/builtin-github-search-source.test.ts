import { describe, expect, it } from "vitest";
import {
  createGitHubSearchWakeSource,
  GITHUB_SEARCH_POLL_INTERVAL_MS,
  parseGitHubSearchItems,
} from "../../src/sources/builtin/github-search.js";
import { builtinWakeSources } from "../../src/sources/builtin/index.js";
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
    dir: "/tmp/pretty-task/github-pr",
    state: {
      get: () => state,
      set: (value) => {
        state = value;
      },
    },
  };
  return { ctx, polls, logs, state: () => state };
}

function searchJson(...items: readonly unknown[]): string {
  return JSON.stringify({ total_count: items.length, items });
}

function item(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    number: 1,
    title: "Fix the thing",
    state: "open",
    updated_at: "2026-01-01T00:00:00Z",
    html_url: "https://github.com/acme/api/issues/1",
    repository_url: "https://api.github.com/repos/acme/api",
    user: { login: "alice" },
    ...overrides,
  };
}

async function start(source: WakeSource, emit: (event: WakeEventInput) => void) {
  await Promise.resolve(source.watch(emit));
}

describe("built-in GitHub search wake sources", () => {
  it("baselines a PR, emits opened and merged actions, and never repeats an update", async () => {
    const events: WakeEventInput[] = [];
    let current = [item()];
    const context = makeContext();
    const source = createGitHubSearchWakeSource({
      kind: "pr",
      runGh: async () => searchJson(...current),
    })(context.ctx);

    await start(source, (event) => events.push(event));
    expect(events).toEqual([]);
    expect(context.polls[0]?.intervalMs).toBe(GITHUB_SEARCH_POLL_INTERVAL_MS);
    expect(context.state()).toEqual({
      seen: { "acme/api#1": { updatedAt: "2026-01-01T00:00:00Z", state: "open" } },
    });

    current = [
      item(),
      item({
        number: 2,
        title: "Review this",
        updated_at: "2026-01-01T00:01:00Z",
        html_url: "https://github.com/acme/api/pull/2",
        pull_request: { merged_at: null },
      }),
    ];
    await context.polls[0]?.tick();
    expect(events).toHaveLength(1);
    expect(events[0]?.key).toBe("github:pr:acme/api#2:2026-01-01T00:01:00Z");
    expect(events[0]?.payload).toMatchObject({
      kind: "pull_request",
      repository: "acme/api",
      number: 2,
      action: "opened",
      state: "open",
    });

    await context.polls[0]?.tick();
    expect(events).toHaveLength(1);

    current = [
      item(),
      item({
        number: 2,
        title: "Review this",
        state: "closed",
        updated_at: "2026-01-01T00:02:00Z",
        html_url: "https://github.com/acme/api/pull/2",
        pull_request: { merged_at: "2026-01-01T00:02:00Z" },
      }),
    ];
    await context.polls[0]?.tick();
    expect(events).toHaveLength(2);
    expect(events[1]?.key).toBe("github:pr:acme/api#2:2026-01-01T00:02:00Z");
    expect(events[1]?.payload).toMatchObject({ action: "merged", state: "closed" });
  });

  it("uses issues for issue detail and pull requests for PR detail", async () => {
    const calls: string[][] = [];
    const context = makeContext();
    const issueSource = createGitHubSearchWakeSource({
      kind: "issue",
      runGh: async (args) => {
        calls.push([...args]);
        return JSON.stringify({ id: 7 });
      },
    })(context.ctx);
    const prSource = createGitHubSearchWakeSource({
      kind: "pr",
      runGh: async (args) => {
        calls.push([...args]);
        return JSON.stringify({ id: 8 });
      },
    })(makeContext().ctx);

    await expect(
      issueSource.fetchDetail?.("github:issue:acme/api#7:2026-01-01T00:00:00Z"),
    ).resolves.toEqual({ id: 7 });
    await expect(
      prSource.fetchDetail?.("github:pr:acme/api#8:2026-01-01T00:00:00Z"),
    ).resolves.toEqual({ id: 8 });
    expect(calls).toEqual([
      ["api", "repos/acme/api/issues/7"],
      ["api", "repos/acme/api/pulls/8"],
    ]);
    await expect(issueSource.fetchDetail?.("github:issue:acme/api#7;rm -rf /:x")).rejects.toThrow(
      "not a GitHub issue key",
    );
    await expect(issueSource.fetchDetail?.("github:pr:acme/api#7:x")).rejects.toThrow(
      "not a GitHub issue key",
    );
  });

  it("parses search items, drops malformed entries, and rejects a missing items array", () => {
    const parsed = parseGitHubSearchItems(
      JSON.stringify({
        items: [
          item({ number: 3, updated_at: "2026-01-02T00:00:00Z" }),
          { title: "no number" },
          item({ number: 4, repository_url: "https://example.com/not-a-repo" }),
        ],
      }),
    );
    expect(parsed.map((entry) => entry.number)).toEqual([3]);
    expect(() => parseGitHubSearchItems(JSON.stringify({ total_count: 0 }))).toThrow(
      "no items array",
    );
  });

  it("registers all three GitHub built-ins with distinct ids", () => {
    expect(builtinWakeSources("/tmp/pi").map((builtin) => builtin.id)).toEqual([
      "github",
      "github-pr",
      "github-issue",
    ]);
  });
});
