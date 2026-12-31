/**
 * Built-in GitHub PR and issue wake sources: search the authenticated user's
 * involved pull requests or issues through the `gh` CLI and emit one event per
 * changed item.
 *
 * The two sources are intentionally separate so a session can listen to pull
 * requests without also receiving issue noise. Their cursors live in
 * `ctx.state` (`{ seen: { "<owner>/<repo>#<number>": { updatedAt, state } } }`)
 * so a cold start only records a baseline and later polls report only new or
 * updated items.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import type { WakeEmit, WakeSource, WakeSourceContext } from "../contract.js";
import { type GitHubCommandRunner, runGhCli } from "./github.js";

export const GITHUB_PR_SOURCE_ID = "github-pr";
export const GITHUB_ISSUE_SOURCE_ID = "github-issue";
export const GITHUB_SEARCH_POLL_INTERVAL_MS = 120_000;

const GITHUB_SEARCH_PAGE_SIZE = 100;
const GITHUB_SEARCH_SEEN_LIMIT = 2000;

export type GitHubSearchKind = "issue" | "pr";

export interface GitHubSearchWakeSourceOptions {
  readonly kind: GitHubSearchKind;
  readonly runGh?: GitHubCommandRunner;
  readonly intervalMs?: number;
  readonly maxSeen?: number;
}

interface GitHubSearchItem {
  readonly repository: string;
  readonly number: number;
  readonly title: string;
  readonly state: string;
  readonly updatedAt: string;
  readonly url?: string;
  readonly author?: string;
  readonly mergedAt?: string;
}

interface SearchSnapshot {
  readonly updatedAt: string;
  readonly state: string;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringField(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" && value !== "" ? value : undefined;
}

function repositoryFromUrl(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const prefix = "https://api.github.com/repos/";
  if (!value.startsWith(prefix)) return undefined;
  const repository = value.slice(prefix.length);
  return /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u.test(repository) ? repository : undefined;
}

function searchItemFrom(value: unknown): GitHubSearchItem | undefined {
  if (!isRecord(value)) return undefined;
  const number = value.number;
  const title = stringField(value, "title");
  const state = stringField(value, "state");
  const updatedAt = stringField(value, "updated_at");
  const repository = repositoryFromUrl(stringField(value, "repository_url"));
  if (
    typeof number !== "number" ||
    !Number.isSafeInteger(number) ||
    number <= 0 ||
    title === undefined ||
    state === undefined ||
    updatedAt === undefined ||
    repository === undefined
  ) {
    return undefined;
  }
  const user = isRecord(value.user) ? value.user : undefined;
  const pullRequest = isRecord(value.pull_request) ? value.pull_request : undefined;
  const url = stringField(value, "html_url");
  const author = user === undefined ? undefined : stringField(user, "login");
  const mergedAt = pullRequest === undefined ? undefined : stringField(pullRequest, "merged_at");
  return {
    repository,
    number,
    title,
    state,
    updatedAt,
    ...(url === undefined ? {} : { url }),
    ...(author === undefined ? {} : { author }),
    ...(mergedAt === undefined ? {} : { mergedAt }),
  };
}

/** Parse one GitHub Search response, dropping malformed or repo-less items. */
export function parseGitHubSearchItems(raw: string): GitHubSearchItem[] {
  const parsed: unknown = JSON.parse(raw);
  if (!isRecord(parsed) || !Array.isArray(parsed.items)) {
    throw new Error("GitHub search response has no items array");
  }
  const output: GitHubSearchItem[] = [];
  for (const item of parsed.items) {
    const parsedItem = searchItemFrom(item);
    if (parsedItem !== undefined) output.push(parsedItem);
  }
  return output.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
}

function readCursor(value: unknown): Map<string, SearchSnapshot> | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value) || !isRecord(value.seen)) return new Map();
  const cursor = new Map<string, SearchSnapshot>();
  for (const [id, snapshot] of Object.entries(value.seen)) {
    if (!isRecord(snapshot)) continue;
    const updatedAt = stringField(snapshot, "updatedAt");
    const state = stringField(snapshot, "state");
    if (updatedAt !== undefined && state !== undefined) {
      cursor.set(id, { updatedAt, state });
    }
  }
  return cursor;
}

function cursorValue(entries: Iterable<readonly [string, SearchSnapshot]>): {
  readonly seen: Record<string, SearchSnapshot>;
} {
  const seen: Record<string, SearchSnapshot> = {};
  for (const [id, snapshot] of entries) seen[id] = snapshot;
  return { seen };
}

function actionFor(item: GitHubSearchItem, previous: SearchSnapshot | undefined): string {
  if (previous === undefined) return "opened";
  if (previous.state !== item.state) {
    if (item.state === "closed") return item.mergedAt === undefined ? "closed" : "merged";
    if (item.state === "open" && previous.state === "closed") return "reopened";
  }
  return "updated";
}

function preview(
  kind: GitHubSearchKind,
  item: GitHubSearchItem,
  previous: SearchSnapshot | undefined,
): Record<string, unknown> {
  return {
    kind: kind === "pr" ? "pull_request" : "issue",
    repository: item.repository,
    number: item.number,
    title: item.title,
    state: item.state,
    action: actionFor(item, previous),
    ...(item.url === undefined ? {} : { url: item.url }),
    ...(item.author === undefined ? {} : { author: item.author }),
    ...(item.mergedAt === undefined ? {} : { mergedAt: item.mergedAt }),
    updatedAt: item.updatedAt,
  };
}

function searchArgs(kind: GitHubSearchKind): string[] {
  const params = new URLSearchParams({
    q: `is:${kind === "pr" ? "pr" : "issue"} involves:@me`,
    sort: "updated",
    order: "desc",
    per_page: String(GITHUB_SEARCH_PAGE_SIZE),
  });
  return ["api", `search/issues?${params.toString()}`];
}

function parseDetailKey(
  key: string,
  kind: GitHubSearchKind,
): { readonly repository: string; readonly number: string } | undefined {
  const match = /^github:(pr|issue):([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)#([1-9]\d*):/u.exec(key);
  if (match === null || match[1] !== kind) return undefined;
  return { repository: match[2] as string, number: match[3] as string };
}

/**
 * Build one search-backed factory. Called once per load with the guarded
 * `ctx`; `watch()` does all I/O as required by the built-in source contract.
 */
export function createGitHubSearchWakeSource(
  options: GitHubSearchWakeSourceOptions,
): (ctx: WakeSourceContext) => WakeSource {
  const { kind } = options;
  const runGh = options.runGh ?? runGhCli;
  const intervalMs = options.intervalMs ?? GITHUB_SEARCH_POLL_INTERVAL_MS;
  const maxSeen = options.maxSeen ?? GITHUB_SEARCH_SEEN_LIMIT;
  const id = kind === "pr" ? GITHUB_PR_SOURCE_ID : GITHUB_ISSUE_SOURCE_ID;
  const label = kind === "pr" ? "pull requests" : "issues";

  return (ctx) => {
    let started = false;
    let stopped = false;

    const check = async (emit: WakeEmit, signal?: AbortSignal): Promise<void> => {
      if (stopped) return;
      const raw = await runGh(searchArgs(kind), signal);
      if (stopped) return;
      const items = parseGitHubSearchItems(raw).slice(0, maxSeen);
      const previous = readCursor(ctx.state.get());
      if (previous === undefined) {
        ctx.state.set(
          cursorValue(
            items.map((item) => [
              `${item.repository}#${String(item.number)}`,
              { updatedAt: item.updatedAt, state: item.state },
            ]),
          ),
        );
        return;
      }

      const next = new Map<string, SearchSnapshot>();
      let changed = false;
      for (const item of items) {
        const itemKey = `${item.repository}#${String(item.number)}`;
        next.set(itemKey, { updatedAt: item.updatedAt, state: item.state });
        const before = previous.get(itemKey);
        if (before?.updatedAt === item.updatedAt && before.state === item.state) continue;
        const at = Date.parse(item.updatedAt);
        emit({
          key: `github:${kind}:${itemKey}:${item.updatedAt}`,
          ...(Number.isFinite(at) ? { at } : {}),
          payload: preview(kind, item, before),
        });
        changed = true;
      }
      if (changed) ctx.state.set(cursorValue(next));
    };

    const source: WakeSource = {
      id,
      describe: `GitHub ${label} involving you, checked through the authenticated gh CLI`,
      async watch(emit, signal) {
        if (started) return;
        started = true;
        try {
          await check(emit, signal);
        } catch (error) {
          if (!stopped) ctx.log(`${id} wake source: ${errorMessage(error)}`);
        }
        if (stopped) return;
        ctx.poll(intervalMs, () => check(emit, signal));
      },
      stop() {
        stopped = true;
      },
      async fetchDetail(key: string): Promise<unknown> {
        const detail = parseDetailKey(key, kind);
        if (detail === undefined) throw new Error(`not a GitHub ${kind} key: ${key}`);
        const raw = await runGh([
          "api",
          `repos/${detail.repository}/${kind === "pr" ? "pulls" : "issues"}/${detail.number}`,
        ]);
        return JSON.parse(raw) as unknown;
      },
    };
    return source;
  };
}
