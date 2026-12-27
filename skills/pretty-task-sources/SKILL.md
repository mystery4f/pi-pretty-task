---
name: pretty-task-sources
description: Write or debug a wake source for a pi-pretty-task event loop — the zero-import .mjs factory, ctx contract, emit keys, state cursors, polling, the project trust gate, and how to verify through reload, the panel and loop list. Use when the user wants an event loop woken by mail, a pull request, a file or another outside event, or asks why a source is skipped, pending confirmation, or never waking its loop.
---

# Wake sources

A wake source is a zero-import `.mjs` file that tells pi-pretty-task something
happened outside the session. It never names a loop and never carries content:
the plugin appends one data line to the loop's own prompt:

```text
wake event: <source> · key <key>
wake event: <source> · keys k1, k2, k3 (+N more)
```

The model wakes up and checks the outside world itself, using what the prompt
says. External body text never enters the wake text.

## Where a source lives

Two directories, scanned once at session start, non-recursive, `.mjs` only:

- `<agentDir>/pretty-task/sources/*.mjs` — user level; loaded automatically
  (`<agentDir>` is `$PI_CODING_AGENT_DIR`, default `~/.pi/agent`).
- `<project>/.pi/pretty-task/sources/*.mjs` — project level; never executed
  until the user explicitly trusts that exact file content.

One id resolves to one source: built-in beats user beats project; a duplicate
loser is skipped and announced, never silently overridden. One file that fails
to load is skipped with a reason and leaves the other sources and the extension
running.

Keep a source's own configuration beside it (`ctx.dir` is its directory). Do not
put a password in a project-level source or its directory — that tree is easy to
commit. Credentials belong in environment variables or a user-level location.

## The contract

The module default-exports a factory function `(ctx) => source`. The file must
contain no `import` declaration, no dynamic `import(...)`, no `require(...)` and
no `export ... from`; the scan strips comments and strings first, so `import.meta`
is refused as well. Reach for globals that need no import — `fetch`, `URL`,
`JSON`, `AbortController`, `process.env`, and
`process.getBuiltinModule("node:fs")` when a source must read a local file.

```js
export default (ctx) => ({
  id: "mail", // required, non-empty string
  describe: "New mail in the inbox", // optional
  apiVersion: 1, // optional; this plugin supports 1
  watch(emit) {
    // all I/O and timers start here
  },
  stop() {
    // required, idempotent; late emit() calls are dropped after this
  },
});
```

The factory runs synchronously and does no I/O: `ctx.log`, `ctx.notify`,
`ctx.poll` and `ctx.state` throw while the factory runs, and a promise returned
from the factory is refused. The loader validates the source before stopping
the old version, so a broken replacement leaves the old source watching.

`watch(emit)` is lazy: it starts only when the first event loop in this session
calls `pretty_task_loop_listen` for this source, and several loops in one session
share one watch. `stop()` runs when the last listening loop unlistens, the loop
ends, or the session closes or reloads. Errors thrown from `watch` or a tick are
logged, not fatal.

### `ctx` — the only door to the plugin

| Member | Meaning |
|---|---|
| `ctx.apiVersion` | Contract version, `1` |
| `ctx.now()` | Current time, epoch milliseconds |
| `ctx.log(message)` | Plugin log line |
| `ctx.notify(message)` | One-line notice to the user |
| `ctx.poll(intervalMs, tick)` | Fixed-cadence timer owned by the plugin |
| `ctx.dir` | Absolute directory of this source file |
| `ctx.state.get()` / `ctx.state.set(value)` | This source's persisted cursor |

- `ctx.poll(intervalMs, tick)` schedules the next tick from the previous tick's
  start. A tick that overlaps the previous one is skipped, not queued; a failed
  tick backs off (factor 2, capped at one hour) and the next success resets it.
  Timers are cleared on stop and reload and do not keep the process alive. Use
  it instead of your own `setInterval`.
- `ctx.state` is isolated per `(sessionId, sourceId)` and persisted atomically
  under the session's `.pi/tasks/<session>/sources/` directory. `get()` is
  `undefined` on a cold start. `set()` is synchronous in memory but queues a
  coalesced disk write; the value must be JSON-serializable or `set()` throws
  before changing anything. Use it as a cursor — which mail id or PR timestamp
  was last seen.
- `ctx.state` is the source's own cursor ("do not report what I already saw");
  the plugin's dedupe window is a second guard ("the source repeated itself").

### `emit` and keys

Call `emit({ key, at? })` from `watch` or a poll tick.

- `key` must be a non-empty string. Control characters (including newlines) are
  stripped, the text is trimmed, and it is capped at 128 code points. An invalid
  key or a non-finite explicit `at` drops the event silently. A missing `at`
  defaults to now.
- The same external event must always produce the same key; two different
  events must produce different keys. `pr-1234-2026-12-27T10:00:00Z` or
  `mail-<messageId>` are good; `Date.now()` or a fresh UUID per poll is not.
- Every event loop keeps the last 200 accepted keys in its record, persisted
  across restarts. A key already in the window is dropped without firing,
  counting or advancing anything. Separate loops and separate sessions each
  have their own window. Very old keys eventually fall out of the 200-key ring.
- The key is the only event data in the wake text, so keep it short and
  meaningful, and never put an external payload in it.

### Event loops and listening

- `pretty_task_loop_create_event` takes `source`, `prompt`, and optionally
  `name`, `guard`, `maxFires`, `expiresIn`. It creates an `ev-…` loop that is not
  listening yet; a schedule or command argument is refused.
- `pretty_task_loop_listen id=ev-…` starts watching for this session. It is
  idempotent and refused when the named source is not loaded (the error lists
  the loaded ids). `pretty_task_loop_unlisten id=ev-…` stops this session's
  watch for that loop without deleting the record; the source's `stop()` runs
  when no loop in the session listens to it any more.
- Listening is per session and there is no machine-level lock: two sessions can
  listen to the same read-only source and each keeps its own state and dedupe
  window. Presence files under `<agentDir>/pretty-task/presence/` only show
  which sessions are listening, and a reader prunes records whose process is
  gone.
- If the previous fire is still running, the agent is busy, or the last fire
  was less than 30 seconds ago, accepted keys are held on the loop record (the
  newest five plus a total) and one catch-up wake fires after the turn settles,
  still respecting the 30-second floor. The catch-up wake lists the merged keys.

## Project trust and reload

- A project source stays `pending confirmation` until trusted. The trust list
  is `<agentDir>/pretty-task/source-trust.json`, one entry per absolute path and
  the sha256 of the file's contents. Editing a trusted file changes its hash and
  puts it back to `pending confirmation` as `trust-changed`.
- `/pretty-task-trust-source` with no argument lists the pending project sources
  (and trusts the only one when there is exactly one); with a path or a file
  name inside the project's source directory it trusts that file, updates the
  hash, reloads sources and prints the reload report.
- `/pretty-task-reload-sources` rescans both directories without `/reload` and
  imports through a cache-busted URL. It loads and validates the new set first:
  a changed source whose replacement fails keeps the old handle running
  (`Kept previous version`), unchanged handles are reused, removed ones stop,
  and conflicts, failures and pending trust are printed.

## Verify a source

- Open `/pretty-task-tasks`: the **Wake sources** area above the rows lists
  every discovered source with its layer, state (`found`, `pending confirmation`,
  `skipped: reason`, `load failed: reason`), listeners, last event time and last
  error. A source that is not listed is in the wrong directory, not `.mjs`, or
  outside the scanned files.
- After editing a user-level source, run `/pretty-task-reload-sources`. After
  writing or editing a project-level source, run `/pretty-task-trust-source`
  (with the path if several are pending).
- Create the loop and arm it:

  ```text
  pretty_task_loop_create_event source: "mail", prompt: "Handle new mail. Read the inbox before acting."
  pretty_task_loop_listen id: "ev-…"
  pretty_task_loop_list id: "ev-…"
  ```

- `pretty_task_loop_list id=ev-…` reports the loop's `source`, `listening` and
  its iterations. After an event arrives, the iteration shows what the turn
  did and its wake text carries `wake event: mail · key …`. To force a check
  sooner, edit the source (which triggers a reload or trust confirmation) or
  shorten its poll interval while testing; there is no test-source command in
  this version.

## Examples

### Mail — poll an inbox API and emit per message id

Credentials come from the environment; the cursor lives in `ctx.state`. The
cold-start branch records the current inbox as baseline instead of waking for
mail that was already there. `stop()` aborts an in-flight fetch.

```js
// ~/.pi/agent/pretty-task/sources/mail.mjs
export default (ctx) => {
  let inflight;
  return {
    id: "mail",
    describe: "New mail in the inbox API",
    apiVersion: 1,
    watch(emit) {
      const url = process.env.MAIL_API_URL;
      const token = process.env.MAIL_API_TOKEN;
      if (!url || !token) {
        ctx.log("mail source: MAIL_API_URL and MAIL_API_TOKEN are required");
        return;
      }
      const cursor = ctx.state.get()?.seen;
      let seen = Array.isArray(cursor) ? cursor : null;

      const check = async () => {
        const response = await fetch(`${url}/messages?unread=1`, {
          headers: { Authorization: `Bearer ${token}` },
          signal: inflight.signal,
        });
        if (!response.ok) throw new Error(`mail API returned ${response.status}`);
        const body = await response.json();
        const ids = body.messages.map((message) => String(message.id)).sort();
        if (seen === null) {
          seen = ids;
          ctx.state.set({ seen });
          return;
        }
        const known = new Set(seen);
        const fresh = ids.filter((id) => !known.has(id));
        seen = ids;
        ctx.state.set({ seen });
        for (const id of fresh) emit({ key: `mail-${id}` });
      };

      inflight = new AbortController();
      ctx.poll(60_000, check);
    },
    stop() {
      inflight?.abort();
    },
  };
};
```

### Pull requests — poll GitHub and emit per updated PR

The key combines the PR number and `updated_at`, so one wake fires for each new
update and the same update never fires twice. A failed request throws out of the
tick, which the plugin logs and retries with backoff.

```js
// ~/.pi/agent/pretty-task/sources/pr-review.mjs
export default (ctx) => ({
  id: "pr-review",
  describe: "An open pull request in the watched repository changed",
  apiVersion: 1,
  watch(emit) {
    const repo = process.env.PR_REPO; // "owner/name"
    const token = process.env.GITHUB_TOKEN;
    if (!repo || !token) {
      ctx.log("pr-review source: PR_REPO and GITHUB_TOKEN are required");
      return;
    }
    const check = async () => {
      const response = await fetch(
        `https://api.github.com/repos/${repo}/pulls?state=open&sort=updated&direction=desc&per_page=20`,
        {
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: "application/vnd.github+json",
          },
        },
      );
      if (!response.ok) throw new Error(`GitHub API returned ${response.status}`);
      const prs = await response.json();
      const snapshot = prs.map((pr) => `${pr.number}@${pr.updated_at}`);
      const previous = ctx.state.get()?.seen;
      ctx.state.set({ seen: snapshot });
      if (!Array.isArray(previous)) return; // cold start: baseline only
      const known = new Set(previous);
      for (const entry of snapshot) {
        if (!known.has(entry)) emit({ key: `pr-${entry}` });
      }
    };
    ctx.poll(120_000, check);
  },
  stop() {},
});
```

## Common pitfalls

- **I/O in the factory** — the factory must return the source synchronously and
  must not log, poll, touch state, fetch or read files. The guarded `ctx`
  throws with `... is not allowed while the source factory runs; do side effects
  inside watch()`; a promise from the factory is refused with `factory must
  return the source synchronously`. Module top-level I/O is also load-time work:
  keep it inside `watch()`.
- **Imports** — `import`, `import(...)`, `require(...)`, `export ... from` and
  even `import.meta` are rejected before the module runs. Use `fetch`,
  `process.env`, `URL`, `process.getBuiltinModule(...)`.
- **Bad keys** — a constant key fires once per loop lifetime and then the ring
  swallows every later event; a fresh timestamp/UUID per poll fires for the same
  event on every poll; a payload pasted into the key leaks external text and may
  be truncated at 128 characters into a collision.
- **No baseline on cold start** — `ctx.state.get()` is `undefined` the first
  time in a session. Without a baseline branch the first poll wakes for every
  old mail or PR; record the snapshot and emit nothing. A new session has its
  own cursor, so it also establishes its own baseline.
- **Forgetting `listen`** — loading a source never starts it; create the event
  loop and call `pretty_task_loop_listen`. Conversely `unlisten` stops the
  source only when no other loop in the session listens to it.
- **Own timers** — `setInterval` outlives `stop()` and keeps the process alive;
  `ctx.poll` handles overlap skip, failure backoff and timer cleanup.
- **Untrusted or edited project source** — a project source never runs before
  `/pretty-task-trust-source`, and any edit invalidates the recorded hash until
  the command is run again. Do not put credentials in the project source tree.
- **Duplicate id** — only one source per id is kept (built-in > user > project);
  the loser is skipped and announced. Keep ids short, lowercase and hyphenated
  because they appear in tool arguments, the wake text and state file names.
