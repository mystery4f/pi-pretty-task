/**
 * Built-in GitHub wake source: poll the authenticated user's unread GitHub
 * notifications through the `gh` CLI and emit one event per changed thread.
 *
 * The source keeps its own cursor in `ctx.state` (`{ seen: { [id]: updated_at } }`)
 * so a cold start only records a baseline and later polls report only new or
 * updated notifications. Notification bodies never enter the event: the payload
 * carries a short preview and `fetchDetail` asks `gh` for the thread on demand.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { execFile } from "node:child_process";
import type { WakeEmit, WakeSource, WakeSourceContext } from "../contract.js";

export const GITHUB_WAKE_SOURCE_ID = "github";
export const GITHUB_POLL_INTERVAL_MS = 120_000;

const GITHUB_PAGE_SIZE = 50;
const GITHUB_SEEN_LIMIT = 2000;
const GH_MAX_BUFFER = 16 * 1024 * 1024;

/** Runs one `gh` command and resolves with stdout; tests inject a fake. */
export type GitHubCommandRunner = (
  args: readonly string[],
  signal?: AbortSignal,
) => Promise<string>;

export interface GitHubWakeSourceOptions {
  readonly runGh?: GitHubCommandRunner;
  readonly intervalMs?: number;
  readonly maxSeen?: number;
}

interface GitHubNotification {
  readonly id: string;
  readonly reason: string;
  readonly updatedAt: string;
  readonly repository?: string;
  readonly subjectTitle?: string;
  readonly subjectType?: string;
  readonly subjectUrl?: string;
  readonly latestCommentUrl?: string;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Delays between `gh` retries; transient network failures should not wait for poll backoff. */
const GH_RETRY_DELAYS_MS = [500, 1500] as const;

function execGh(args: readonly string[], signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      "gh",
      [...args],
      {
        encoding: "utf8",
        maxBuffer: GH_MAX_BUFFER,
        windowsHide: true,
        ...(signal === undefined ? {} : { signal }),
      },
      (error, stdout, stderr) => {
        if (error !== null) {
          const detail = String(stderr).trim();
          reject(
            new Error(
              detail === ""
                ? `gh ${args.join(" ")} failed: ${error.message}`
                : `gh ${args.join(" ")} failed: ${detail}`,
            ),
          );
          return;
        }
        resolve(String(stdout));
      },
    );
  });
}

function isTransientGhFailure(error: unknown): boolean {
  const message = errorMessage(error).toLowerCase();
  return [
    "tls handshake timeout",
    "connection reset",
    "econnreset",
    "etimedout",
    "temporarily unavailable",
    "no such host",
  ].some((needle) => message.includes(needle));
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** Default runner: `gh` owns authentication (keyring, hosts, GH_TOKEN, GITHUB_TOKEN). */
export async function runGhCli(args: readonly string[], signal?: AbortSignal): Promise<string> {
  for (let attempt = 0; ; attempt += 1) {
    if (signal?.aborted) throw new Error("gh command aborted");
    try {
      return await execGh(args, signal);
    } catch (error) {
      const waitMs = GH_RETRY_DELAYS_MS[attempt];
      if (waitMs === undefined || !isTransientGhFailure(error)) throw error;
      await delay(waitMs);
    }
  }
}

function notificationArgs(): string[] {
  return [
    "api",
    "--paginate",
    "--slurp",
    `notifications?all=false&per_page=${String(GITHUB_PAGE_SIZE)}`,
  ];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringField(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" && value !== "" ? value : undefined;
}

function notificationFrom(value: unknown): GitHubNotification | undefined {
  if (!isRecord(value)) return undefined;
  const rawId = value.id;
  const id =
    typeof rawId === "string" ? rawId : typeof rawId === "number" ? String(rawId) : undefined;
  const reason = stringField(value, "reason");
  const updatedAt = stringField(value, "updated_at");
  if (id === undefined || reason === undefined || updatedAt === undefined) return undefined;
  const subject = isRecord(value.subject) ? value.subject : undefined;
  const repository = isRecord(value.repository) ? value.repository : undefined;
  return {
    id,
    reason,
    updatedAt,
    ...(repository === undefined
      ? {}
      : {
          ...(stringField(repository, "full_name") === undefined
            ? {}
            : { repository: stringField(repository, "full_name") as string }),
        }),
    ...(subject === undefined
      ? {}
      : {
          ...(stringField(subject, "title") === undefined
            ? {}
            : { subjectTitle: stringField(subject, "title") as string }),
          ...(stringField(subject, "type") === undefined
            ? {}
            : { subjectType: stringField(subject, "type") as string }),
          ...(stringField(subject, "url") === undefined
            ? {}
            : { subjectUrl: stringField(subject, "url") as string }),
          ...(stringField(subject, "latest_comment_url") === undefined
            ? {}
            : { latestCommentUrl: stringField(subject, "latest_comment_url") as string }),
        }),
  };
}

/** Flatten the `--slurp` page array (or a plain array from a test) into notifications. */
export function parseGitHubNotifications(raw: string): GitHubNotification[] {
  const parsed: unknown = JSON.parse(raw);
  const pages = Array.isArray(parsed) ? parsed : [parsed];
  const output: GitHubNotification[] = [];
  for (const page of pages) {
    const items = Array.isArray(page) ? page : isRecord(page) && "id" in page ? [page] : [];
    for (const item of items) {
      const notification = notificationFrom(item);
      if (notification !== undefined && notification.reason !== "subscribed") {
        output.push(notification);
      }
    }
  }
  return output.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
}

function readSeen(value: unknown): Map<string, string> | undefined {
  // `undefined` is the only cold-start signal; a malformed state is treated as
  // an empty cursor so the next successful poll can repair it.
  if (value === undefined) return undefined;
  if (!isRecord(value) || !isRecord(value.seen)) return new Map();
  const seen = new Map<string, string>();
  for (const [id, updatedAt] of Object.entries(value.seen)) {
    if (typeof updatedAt === "string") seen.set(id, updatedAt);
  }
  return seen;
}

function cursorValue(entries: Iterable<readonly [string, string]>): {
  readonly seen: Record<string, string>;
} {
  const seen: Record<string, string> = {};
  for (const [id, updatedAt] of entries) seen[id] = updatedAt;
  return { seen };
}

function preview(notification: GitHubNotification): Record<string, unknown> {
  return {
    reason: notification.reason,
    ...(notification.repository === undefined ? {} : { repository: notification.repository }),
    subject: {
      ...(notification.subjectTitle === undefined ? {} : { title: notification.subjectTitle }),
      ...(notification.subjectType === undefined ? {} : { type: notification.subjectType }),
      ...(notification.subjectUrl === undefined ? {} : { url: notification.subjectUrl }),
      ...(notification.latestCommentUrl === undefined
        ? {}
        : { latestCommentUrl: notification.latestCommentUrl }),
    },
  };
}

function parseNotificationKey(key: string): string | undefined {
  const match = /^github:notification:(\d+):/u.exec(key);
  return match?.[1];
}

/**
 * Build the factory for the built-in GitHub source. The returned function is
 * called once per load with the guarded `ctx`; `watch()` does all I/O.
 */
export function createGitHubWakeSource(
  options: GitHubWakeSourceOptions = {},
): (ctx: WakeSourceContext) => WakeSource {
  const runGh = options.runGh ?? runGhCli;
  const intervalMs = options.intervalMs ?? GITHUB_POLL_INTERVAL_MS;
  const maxSeen = options.maxSeen ?? GITHUB_SEEN_LIMIT;

  return (ctx) => {
    let started = false;
    let stopped = false;

    const check = async (emit: WakeEmit, signal?: AbortSignal): Promise<void> => {
      if (stopped) return;
      const raw = await runGh(notificationArgs(), signal);
      if (stopped) return;
      const notifications = parseGitHubNotifications(raw).slice(0, maxSeen);
      const previous = readSeen(ctx.state.get());
      if (previous === undefined) {
        ctx.state.set(cursorValue(notifications.map((item) => [item.id, item.updatedAt])));
        return;
      }
      const next = new Map<string, string>();
      let changed = false;
      for (const notification of notifications) {
        next.set(notification.id, notification.updatedAt);
        if (previous.get(notification.id) === notification.updatedAt) continue;
        const at = Date.parse(notification.updatedAt);
        emit({
          key: `github:notification:${notification.id}:${notification.updatedAt}`,
          ...(Number.isFinite(at) ? { at } : {}),
          payload: preview(notification),
        });
        changed = true;
      }
      if (changed) ctx.state.set(cursorValue(next));
    };

    const source: WakeSource = {
      id: GITHUB_WAKE_SOURCE_ID,
      describe:
        "GitHub notifications: mentions, review requests, assignments and CI activity through the authenticated gh CLI",
      async watch(emit, signal) {
        if (started) return;
        started = true;
        try {
          await check(emit, signal);
        } catch (error) {
          // A first failure must not kill the watch: log it and let the poll
          // runner retry with its usual backoff.
          if (!stopped) ctx.log(`github wake source: ${errorMessage(error)}`);
        }
        if (stopped) return;
        ctx.poll(intervalMs, () => check(emit, signal));
      },
      stop() {
        stopped = true;
      },
      async fetchDetail(key: string): Promise<unknown> {
        const id = parseNotificationKey(key);
        if (id === undefined) throw new Error(`not a GitHub notification key: ${key}`);
        const raw = await runGh(["api", `notifications/threads/${id}`]);
        return JSON.parse(raw) as unknown;
      },
    };
    return source;
  };
}
