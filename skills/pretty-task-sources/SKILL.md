---
name: pretty-task-sources
description: Write or debug a wake source for a pi-pretty-task event loop — the TypeScript module factory, third-party imports, ctx contract, emit keys, state cursors, polling, the project trust gate, dependency auto-install, and how to verify through reload, the panel and loop list. Use when the user wants an event loop woken by mail, a pull request, a file or another outside event, or asks why a source is skipped, pending confirmation, or never waking its loop.
---

# Wake sources

A wake source is a `.ts` module that tells pi-pretty-task something happened
outside the session. It never names a loop. The plugin appends one data line to
the loop's own prompt, plus an optional bounded payload block:

```text
wake event: <source> · key <key>
wake event: <source> · keys k1, k2, k3 (+N more)

<wake-event source="…" key="…" trusted="false">
…payload preview…
</wake-event>
```

The model wakes up and checks the outside world itself, using what the prompt
says. A payload is untrusted external content wrapped in an escaped boundary
block with `trusted="false"`; tags and newlines in the payload cannot forge or
close the boundary. Payloads are truncated with a `[truncated]` marker and a
`truncated="true"` attribute when bounded, and merged wakes share a combined
cap. The loop record never stores payloads, and dedupe still looks only at the
key.

## Where a source lives

Two work directories, scanned once at session start, non-recursive, `.ts` only:

- `<agentDir>/pretty-task/sources/*.ts` — user level; loaded automatically
  (`<agentDir>` is `$PI_CODING_AGENT_DIR`, default `~/.pi/agent`).
- `<project>/.pi/pretty-task/sources/*.ts` — project level; never executed
  until the user explicitly trusts that exact file content.

Each work directory (`<agentDir>/pretty-task/` and
`<project>/.pi/pretty-task/`) also holds a `package.json` and a
`tsconfig.json`:

- A missing `package.json` is created with `type: "module"` and
  `@types/node`; declare any third-party packages a source imports under
  `dependencies` (or `devDependencies`) there. Existing `package.json` files
  are never overwritten.
- A generated `tsconfig.json` (marked with a `//` key) maps
  `pi-pretty-task/wake-source` to the plugin's type declarations and includes
  `sources/**/*.ts`, so the editor resolves types without extra setup. The
  plugin refreshes its own marked tsconfig when its install path changes and
  leaves a user-authored tsconfig alone. Delete the file to stop refreshing it.
- On `/pretty-task-reload-sources`, `/reload`, and session start, the plugin
  checks both work directories: it creates/refreshes these config files and
  runs `npm install` when the declared dependencies changed or a declared
  package is missing under `node_modules/`. A one-time `npm install` for a
  brand-new scaffold is skipped; install failures are shown as a warning and
  retried on the next reload, without failing the source load.

One id resolves to one source: built-in beats user beats project; a duplicate
loser is skipped and announced, never silently overridden. One file that fails
to load is skipped with a reason and leaves the other sources and the extension
running.

Keep a source's own configuration beside it (`ctx.dir` is its directory), and
fixed default params in a sibling `<stem>.params.json` (see below). Do not
put a password in a project-level source or its directory — that tree is easy to
commit. Credentials belong in environment variables or a user-level location.

## Built-in sources

A few sources ship inside the package itself; they need no `.ts` file, no
dependency install and no trust step, and their id wins over a user or project
source with the same id.

`github` polls `/notifications` through the authenticated `gh` CLI every 120
seconds — mentions, review requests, assignments, comments and CI activity —
while skipping `subscribed` noise. Its cold-start run only records the current
notifications as a baseline, and each later wake uses
`github:notification:<id>:<updated_at>` as the key, so a new comment on the same
thread wakes again. It keeps that baseline in `ctx.state`.

`github-pr` and `github-issue` poll GitHub Search (`involves:@me`) for pull
requests and issues involving you. Their keys are
`github:pr:<owner>/<repo>#<number>:<updated_at>` and
`github:issue:<owner>/<repo>#<number>:<updated_at>`; the payload carries
`action` (`opened`, `updated`, `closed`, `merged`, `reopened`). They are
separate sources so listening to PR activity does not also bring issue noise.
Listening to `github` together with `github-pr` or `github-issue` can wake
twice for the same event; pick the one you need.

All three take no `<stem>.params.json`, no `.autostart.json` and no loop
`params` instance; authenticate `gh` (`gh auth login`, or
`GH_TOKEN`/`GITHUB_TOKEN`) and create an event loop naming the source
(ADR-0073, ADR-0074).

## Source-level params config

A wake source `.ts` file may have a sibling `<stem>.params.json` holding fixed default params for that source (`mail.ts` → `mail.params.json`; dots in the stem are kept, e.g. `github.issues.ts` → `github.issues.params.json`). It applies to file-backed sources only (built-in sources have no config), and a config file with no matching `.ts` is ignored. Plain `<stem>.json` is not read.

The file is one top-level plain JSON object — the object is the defaults, with no wrapper key. It must be strict UTF-8 JSON (optional BOM; no comments or trailing commas), values are pure JSON, and the canonical sorted-key serialization is at most 4096 UTF-8 bytes; `{}` is valid. Example:

```json
{
  "owner": "acme",
  "repo": "default-repo",
  "filters": { "state": "open" }
}
```

On source load the fixed defaults merge shallowly with each loop's own `params`:

```json
{
  "owner": "acme",
  "repo": "api",
  "filters": { "milestone": "v2" }
}
```

That is the effective params for a loop with `params: {"repo":"api","filters":{"milestone":"v2"}}` against the config above: only top-level keys merge; loop keys win and nested objects/arrays replace the config value whole (no deep merge). With a config file the effective params are always an object (even if both sides are `{}`), passed as the deeply frozen canonical `ctx.params` and used for instance identity; the merged result must also fit 4096 bytes or `listen` fails with a teaching error. Without a config file, behavior is unchanged: loop `params` as given, or `undefined` and the old parameterless instance when the loop has none. Loop records store only the loop's own `params`, never the source defaults; lists and the panel show loop `params` on the loop row while listener/presence rows show the effective params.

Validation and reload: config is read in the same single-source check as the source, after project trust for a project source (an untrusted source stays pending and its config is not read) and before import/factory. A missing file is normal. A read failure, bad JSON, wrong top-level shape, invalid values or a value over 4096 bytes skips only that source as `invalid-config`, with the config file path in the reason; other sources keep loading. The file is not watched: edit it and run `/pretty-task-reload-sources` or `/reload`. Editing config alone does not change the source's trust hash, but counts as a changed source on reload and rebuilds active source instances with the new effective params (loop records stay untouched). A bad config on reload keeps the previous source and its instances running and reports the failure. Never put credentials in `.params.json` or loop `params`: both are stored/displayed; use environment variables or a credentials file beside the source read in `watch()` via `ctx.dir` (keep credentials out of project trees).

## Autostart declaration

A source may also carry a sibling `<stem>.autostart.json` (`job.ts` →
`job.autostart.json`; dots in the stem are kept, e.g. `github.issues.ts` →
`github.issues.autostart.json`). It applies to file-backed sources only, and a
file with no matching `.ts` is ignored. The two sidecars do different things:
`<stem>.params.json` holds **fixed default params** merged into every loop's
`ctx.params`; `<stem>.autostart.json` is a **startup declaration** that creates
and arms an event loop for you in a fresh session when its condition holds — it
carries the loop's own prompt, so nothing merges into `ctx.params`.

The file is strict JSON (optional BOM; no comments or trailing commas). Unknown
keys are refused, and an invalid declaration never skips the source — it just
shows as `autostart: invalid (reason)` in `pretty_task_wake_sources` (and the
log) while the source keeps loading. Copyable example:

```json
{
  "when": { "env": "MY_FLAG", "path": ".git" },
  "loop": {
    "prompt": "Summarize the new records and send them to me",
    "name": "watch-dir",
    "params": { "channel": "general" },
    "guard": { "path": ".tmp/ready" },
    "maxFires": 10,
    "expiresIn": "24h"
  }
}
```

- `when` (optional; absent means always): `env` holds when that environment
  variable is set and non-empty in the session process; `path` holds when it
  exists (`stat`), a relative one resolved against the session directory; both
  present means both must hold. Only these two pure-data predicates — no
  commands, no network.
- `autostartWhen({ cwd })` (optional, on the base source object): the host calls
  it only on `attach`/`reload` when a valid declaration exists, never during
  discovery and never on a `loop.params` instance; only a real boolean counts,
  `throw new Error(...)` gives the reason, and a non-boolean/throw/rejection/
  3-second timeout is unmet with the reason logged and shown as
  `autostart.problem` while the source still loads and watches.
- `loop` (required): a subset of `pretty_task_loop_create_event` fields —
  `prompt` (required, non-empty), `name`, `params` (loop instance selector,
  validated like a loop's own `params`, at most 4096 bytes), `guard`, `maxFires`,
  `expiresIn`. `schedule`, `source`, `command` and `listen` are not allowed.

When it runs: only on session attach and at the end of a source reload, only for
**loaded** sources (pending/untrusted and skipped ones are never evaluated).
Condition met → create the loop it names (recording the sidecar path on the
loop, `autoStartFile`) and start listening; an existing `running` loop for the
same declaration that is not listening is armed, and a `paused`/`completed` one
is left alone. Condition unmet → unlisten a listening matching loop, but keep its
record. A failure to create or listen is logged (`could not autostart …`) and
shown as an `autostart` problem; it never fails the reload. Editing the
declaration only affects loops created afterwards; to stop for good, delete the
declaration (an existing auto loop stays as an ordinary event loop) or make
`when` false and reload.

Verify: put the source `.ts` and its `.autostart.json` in the same work
directory, run `/pretty-task-reload-sources`, then `pretty_task_wake_sources` —
the source's row gains `autostart: active -> <loop id>` when its condition holds
(or `autostart: inactive` / `autostart: invalid (reason)`); `pretty_task_loop_list`
shows the created event loop listening on that source.

## The contract

The module default-exports a factory function `(ctx) => source`. Node runs the
`.ts` file directly (type stripping, Node >= 22.19), so use erasable TypeScript
syntax: type annotations, interfaces and `import type` are fine; `enum`,
`namespace`, parameter properties and `import =` are refused unless transformed.
A source may import third-party packages declared in the work directory's
`package.json`; type-only imports from `pi-pretty-task/wake-source` resolve to
the plugin's declarations in the editor and are stripped before execution.

```ts
import type {
  WakeEmit,
  WakeSource,
  WakeSourceAutostartContext,
  WakeSourceContext,
} from "pi-pretty-task/wake-source";

export default (ctx: WakeSourceContext): WakeSource => ({
  id: "mail", // required, non-empty string
  describe: "New mail in the inbox", // optional
  exclusive: false, // optional; true only for a fixed local port, a single-session external service, or a local device/file lock
  apiVersion: 1, // optional; this plugin supports 1
  watch(emit: WakeEmit, signal?: AbortSignal) {
    // all I/O and timers start here; signal aborts when the watch stops
  },
  stop() {
    // required, idempotent; late emit() calls are dropped after this
  },
  autostartWhen(context: WakeSourceAutostartContext): boolean | Promise<boolean> {
    // optional; called only on attach/reload when a valid .autostart.json exists
    return context.cwd.length > 0;
  },
  fetchDetail(key: string): unknown | Promise<unknown> {
    // optional; return undefined for an unknown key
  },
});
```

The factory runs synchronously and does no I/O: `ctx.log`, `ctx.notify`,
`ctx.poll` and `ctx.state` throw while the factory runs, and a promise returned
from the factory is refused. The loader validates the source before stopping
the old version, so a broken replacement leaves the old source watching.

`exclusive?: boolean` declares that this source must not run in two sessions at once: a fixed local listening port, an external service that allows only one session or connection, or a local device/file lock. Ordinary outbound polling, WebSocket and IMAP sources do not declare it — client IPs and local ports are normally ephemeral — and the plugin never infers exclusivity from an IP, port or network shape. With the wake bus off (the default), the declaration is only a hint: the plugin shows a notice in the panel, in `pretty_task_loop_listen`'s result, and in `/pretty-task-test-source` (including `--listen`) when another session is already listening to the same exclusive source; it never blocks listening, writes no lock, and keeps presence unchanged. With `settings.wakeBus.enabled` on, the bus makes it a real claim: the first subscribing session owns the watch, later sessions are refused with `exclusive-claimed` and their loop stays not listening until the holder unlistens or its connection closes. Multiple loops in one session do not conflict with each other.
`watch(emit, signal)` is lazy: it starts only when the first event loop in this
session calls `pretty_task_loop_listen` for this source instance, and loops
sharing the same canonical effective `params` share one watch. A distinct
effective `params` object gets its own factory call with `ctx.params`, its own
watch, `stop()`, state and presence entry. When the source has a
`<stem>.params.json` config, the discovery factory call receives the frozen
fixed defaults as `ctx.params` and doubles as the default instance reused by
loops whose effective params equal those defaults; without a config file (and
without loop params) the discovery call keeps `ctx.params === undefined` and is
the old parameterless instance. `stop()` runs
when the last listening loop of that instance unlistens, the loop ends, or the
session closes or reloads; the plugin aborts `signal` right
before `stop()`, so pass it to `fetch`/SDK calls or listen for `"abort"`. `stop()`
is still called every time and must stay idempotent; an old `watch(emit)` source
that ignores the optional signal keeps working. Errors thrown from `watch` or a
tick are logged, not fatal (a rejection after stop is treated as cancellation).

### `ctx` — the only door to the plugin

| Member | Meaning |
|---|---|
| `ctx.apiVersion` | Contract version, `1` |
| `ctx.now()` | Current time, epoch milliseconds |
| `ctx.log(message)` | Plugin log line |
| `ctx.notify(message)` | One-line notice to the user; over the wake bus it is broadcast to every subscribing session of that source instance |
| `ctx.poll(intervalMs, tick)` | Fixed-cadence timer owned by the plugin |
| `ctx.dir` | Absolute directory of this source file |
| `ctx.params` | This instance's effective canonical params object (deeply frozen): source `<stem>.params.json` defaults shallow-merged with the loop's own `params` (loop keys win); `undefined` only for the parameterless instance (no config file and no loop params) |
| `ctx.state.get()` / `ctx.state.set(value)` | This source instance's persisted cursor |

- `ctx.poll(intervalMs, tick)` schedules the next tick from the previous tick's
  start. A tick that overlaps the previous one is skipped, not queued; a failed
  tick backs off (factor 2, capped at one hour) and the next success resets it.
  Timers are cleared on stop and reload and do not keep the process alive. Use
  it instead of your own `setInterval`.
- `ctx.state` is isolated per source instance: `(sessionId, sourceId)` for the
  parameterless instance (only with no config file and no loop params, the same
  path as before) and `(sessionId, sourceId, canonicalParams)` for a params
  instance (the effective params, including config defaults), persisted
  atomically under the session's `.pi/tasks/<session>/sources/` directory (bus off); with `wakeBus.enabled` on, the bus keeps machine-instance state under `<agentDir>/pretty-task/bus/state/...` (see Wake bus mode below).
  `get()` is
  `undefined` on a cold start. `set()` is synchronous in memory but queues a
  coalesced disk write; the value must be JSON-serializable or `set()` throws
  before changing anything. Use it as a cursor — which mail id or PR timestamp
  was last seen.
- `ctx.state` is the source's own cursor ("do not report what I already saw");
  the plugin's dedupe window is a second guard ("the source repeated itself").

## Machine-wide wake bus mode

`settings.wakeBus.enabled` defaults to `false`; while off, every session loads and watches sources locally as above. With it on and after `/reload`, one lazily started bus process per `agentDir` holds one `watch()` per source instance and fans events out to subscribing sessions. Each session keeps its own subscription, its own cursor file `<cwd>/.pi/tasks/<sessionId>/sources/bus-cursors.json`, and its own per-loop 200-key dedupe ring — an event deduped in one session still wakes another. A shared source has no listen lock; an `exclusive: true` source is claimed by the first session and refused to others with `exclusive-claimed`, releasing on the holder's last unlisten/loop end/disconnect. The bus exits 30 seconds after the last client disconnects.

Source code that must behave in both modes:

- `ctx.state`: off — per session under `.pi/tasks/<session>/sources/`; on — machine-instance scoped under `<agentDir>/pretty-task/bus/state/{user,project-<hash>}/<source>[.<paramsHash>].json`. Old per-session state files are not migrated but remain usable when the bus is off again.
- `process.cwd()`: not the session's working directory in bus mode; resolve paths from `ctx.dir` or `ctx.params`.
- Credentials: the bus inherits the environment of the session that first starts it; put secrets in a credentials file beside the source read via `ctx.dir`, or in the user login environment — never in `params`.
- `ctx.notify`: broadcast to every subscribing session of that instance (each shows it once); `ctx.log` writes `<agentDir>/pretty-task/bus/bus.log`.
- Loading: the bus imports sources with Node's native type-stripping `import()` (no transpiler). A CommonJS dependency's named import such as `import { trim } from "lodash"` fails there with `Named export … not found`; a failed subscribe falls back to a session-local watch, shown as `watch: local (<reason>)` in `pretty_task_wake_sources`, with the full line in `<agentDir>/pretty-task/wake.log`.
- Reload: a valid new implementation replaces the watch for all subscribing sessions and keeps state; an untrusted/broken replacement keeps the old watch running and reports the error.
- Event history remains inspection-only; in bus mode the bus is the sole writer, merging each session's reported loop outcomes by key.

### `emit` and keys

Call `emit({ key, at?, payload? })` from `watch` or a poll tick.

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
- `payload` is optional external content for the wake preview: a string is
  kept as-is and any other serializable value becomes 2-space pretty JSON. The
  preview is capped at 2000 characters per event (marked with `[truncated]` and
  `truncated="true"` when cut) and at 6000 characters across the blocks shown
  on one merged wake; payloads are escaped in the wake block, never stored on
  the loop record, and never affect dedupe.
- Keep the key short and meaningful; the payload carries the external body.
- Sources may define optional `fetchDetail(key)` (sync or async) returning the
  full detail for one key, or `undefined` for an unknown key. The model calls
  `pretty_task_wake_detail source key` to read it as bounded untrusted
  `<wake-detail … trusted="false">` content (capped at 12000 characters);
  sources without it or an unknown key return a clear error.
### Event loops and listening

- `pretty_task_loop_create_event` takes `source`, `prompt`, and optionally
  `name`, `guard`, `maxFires`, `expiresIn`, and `params`. `params` is a
  top-level JSON object, canonicalized with sorted keys (max 4096 UTF-8 bytes)
  and fixed at creation — `pretty_task_loop_update` cannot change it. The
  loop's `params` are merged shallowly with any source-level `<stem>.params.json`
  defaults (loop keys win; nested objects/arrays replaced whole) to form the
  effective params; distinct canonical effective params are separate source
  instances: each calls the factory with `ctx.params`, gets its own watch,
  stop, state path and presence entry; `{}` differs from omitting `params`,
  and the parameterless instance only exists with no config file and no loop
  params. Never put credentials in `params`: they are
  stored in the loop record, printed by lists and the panel, and written into
  presence files. It creates an `ev-…` loop that is not listening yet; a
  schedule or command argument is refused.
- `pretty_task_loop_listen id=ev-…` starts watching this loop's source instance
  for this session (creating that instance's factory call on first listen). It is
  idempotent and refused when the named source is not loaded (the error lists
  the loaded ids). `pretty_task_loop_unlisten id=ev-…` stops this session's
  watch for that loop without deleting the record; when no loop in the session
  listens to that source instance any more its `signal` aborts and `stop()` runs.
- Listening is per session and there is no machine-level lock: two sessions can
  listen to the same read-only source and each keeps its own state and dedupe
  window. Presence files under `<agentDir>/pretty-task/presence/` record the
  source id and, for a params instance, its canonical effective params; each instance has
  its own file, and a reader prunes records whose process is
  gone.
- `exclusive: true` is a hint, not a lock: when another session is already listening to the same exclusive source, the panel row gets a warning line, `pretty_task_loop_listen` appends `Notice: …` to its success text, and `/pretty-task-test-source` prints the same notice (both read-only and `--listen`). Listening still proceeds, presence is unchanged, and the notice is skipped for loops in the same session.
- If the previous fire is still running, the agent is busy, or the last fire
  was less than 30 seconds ago, accepted keys are held on the loop record (the
  newest five plus a total) and one catch-up wake fires after the turn settles,
  still respecting the 30-second floor. The catch-up wake lists the merged keys
  and includes bounded payload blocks for the shown keys held in memory since
  that fire; payloads are not persisted, so a restart drops pending previews.

### Wake history

- Each wake source keeps one sidecar history file:
  `<agentDir>/pretty-task/history/<safeSourceId>.json`, written atomically. It
  holds the newest 500 entries with rolling eviction, survives restarts and
  reloads, and is cleared by deleting the file. A missing, corrupt or
  wrong-shaped file reads as an empty history.
- One source event writes one entry:
  `{ "at": <epoch ms>, "source": "<sourceId>", "key": "<key>", "outcomes": [{ "loopId": "<loopId>", "outcome": "woke" | "merged" | "deduped" | "pending" | "dropped" | "invalid" }] }`.
  An event rejected before any loop sees it (invalid at the source, dropped
  while stopped or unwatched) uses an empty `loopId`. No payload is stored.
- History is inspection-only: it never affects dedupe, pending keys, the
  200-key ring or wake/merge semantics, and a failed history write never stops
  a wake.
- Inspect it in an event loop's panel detail page (History section), in
  `pretty_task_loop_list` with an event-loop id (a `history:` block), or in the
  panel's source page opened with `w` on the list (Tab/Shift+Tab walks sources).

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
  imports through a cache-busted URL. Before reloading it checks both work
  directories for workspace config (reporting `Workspace config created/updated:
  <file>`) and the loader checks/installs declared dependencies (reporting
  `Workspace dependencies installed: <dir>` or a warning with the npm failure
  detail). It loads and validates the new set first: a changed source whose
  replacement fails keeps the old handle running (`Kept previous version`),
  unchanged handles are reused, removed ones stop, and conflicts, failures and
  pending trust are printed.
- A source's `<stem>.params.json` is re-read on the same loads and reloads; it
  is not watched and is not part of the trust hash, so editing only the config
  does not put a project source back to `pending confirmation`. A reload whose
  config changed treats the source as changed and rebuilds active source
  instances with the new effective params (loop records are unchanged); a
  malformed config skips the source on initial load or keeps the old source and
  running instances on reload and reports the failure.

## Verify a source

- Open `/pretty-task-tasks`: the **Wake sources** area above the rows lists
  every discovered source instance (id plus effective canonical params when present) with
  its layer, state (`found`, `pending confirmation`, `skipped: reason`,
  `load failed: reason`), listeners, last event time and last
  error. A source that is not listed is in the wrong directory, not `.ts`, or
  outside the scanned files. An exclusive source adds ` · exclusive` after its status, and a warning line under its row names the other listening session; the source stays listed and listening is never blocked.
- After editing a user-level source, run `/pretty-task-reload-sources`. After
  writing or editing a project-level source, run `/pretty-task-trust-source`
  (with the path if several are pending).
- Create the loop and arm it:

  ```text
  pretty_task_loop_create_event source: "mail", prompt: "Handle new mail. Read the inbox before acting."
  pretty_task_loop_listen id: "ev-…"
  pretty_task_loop_list id: "ev-…"
  ```

- `pretty_task_loop_list id=ev-…` reports the loop's `source`, `params` (when present), `listening` and
  its iterations. After an event arrives, the iteration shows what the turn
  did and its wake text carries `wake event: mail · key …`, plus a
  `<wake-event … trusted="false">` block when the source emitted a payload.
  Use `pretty_task_wake_detail source: "mail", key: "…"` to read one key's
  bounded detail when the source defines `fetchDetail(key)`; otherwise it
  returns a clear error. To force a check sooner, edit the source (which
  triggers a reload or trust confirmation) or shorten its poll interval while
  testing.
- `/pretty-task-test-source <id>` shows one source read-only from the same view as
  the panel: id, layer, file, describe, state with code and reason, listeners, last
  event, last error, and the next step for pending, skipped or failed entries.
  An unknown id lists discovered ids and unloaded filenames; read-only never imports
  a pending source and never starts `watch()`, though the first read of a session
  may load sources and install workspace dependencies. An exclusive source with another live listener prints a `Notice: …` line in the output.
- Add `--listen <seconds>` (an integer from 1 to 600) to run `watch()` in a fresh
  temporary context with in-memory state and no real cursor, dedupe window, presence
  or loop write. It refuses sources that are not `found`, warns before starting
  that `watch()` may make real network/API calls or read credentials beside the
  source (plus the exclusive conflict notice, when present, in both the startup warning and the final report), lists emitted keys (up to 50, duplicates kept; log/notify up to 20 each),
  and calls `stop()` once with a 5-second wait. Use it to see emitted keys without
  arming a real loop; a timeout or early-returning promise still runs cleanup.
  The isolated trial uses the source's `<stem>.params.json` defaults as its effective `ctx.params` (no loop params); an invalid config refuses the trial with the same `invalid-config` reason.

## Examples

### Mail — poll an inbox API and emit per message id

Credentials come from the environment; the cursor lives in `ctx.state`. The
cold-start branch records the current inbox as baseline instead of waking for
mail that was already there. The plugin's `signal` cancels an in-flight fetch, and
`stop()` stays an idempotent cleanup.

```ts
// ~/.pi/agent/pretty-task/sources/mail.ts
import type { WakeEmit, WakeSource, WakeSourceContext } from "pi-pretty-task/wake-source";

interface MailBody {
  messages?: Array<{ id?: unknown }>;
}

export default (ctx: WakeSourceContext): WakeSource => ({
  id: "mail",
  describe: "New mail in the inbox API",
  apiVersion: 1,
  watch(emit: WakeEmit, signal?: AbortSignal) {
    const url = process.env.MAIL_API_URL;
    const token = process.env.MAIL_API_TOKEN;
    if (!url || !token) {
      ctx.log("mail source: MAIL_API_URL and MAIL_API_TOKEN are required");
      return;
    }
    const cursor = ctx.state.get() as { seen?: unknown } | undefined;
    const seenValue = cursor?.seen;
    let seen: string[] | null = Array.isArray(seenValue) ? seenValue.map(String) : null;

    const check = async () => {
      const response = await fetch(`${url}/messages?unread=1`, {
        headers: { Authorization: `Bearer ${token}` },
        signal,
      });
      if (!response.ok) throw new Error(`mail API returned ${response.status}`);
      const body = (await response.json()) as MailBody;
      const ids = (body.messages ?? []).map((message) => String(message.id)).sort();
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

    ctx.poll(60_000, check);
  },
  stop() {},
});
```

### Pull requests — poll GitHub and emit per updated PR

The key combines the PR number and `updated_at`, so one wake fires for each new
update and the same update never fires twice. A failed request throws out of the
tick, which the plugin logs and retries with backoff.

```ts
// ~/.pi/agent/pretty-task/sources/pr-review.ts
import type { WakeEmit, WakeSource, WakeSourceContext } from "pi-pretty-task/wake-source";

interface PullRequest {
  number: number;
  updated_at: string;
}

export default (ctx: WakeSourceContext): WakeSource => ({
  id: "pr-review",
  describe: "An open pull request in the watched repository changed",
  apiVersion: 1,
  watch(emit: WakeEmit) {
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
      const prs = (await response.json()) as PullRequest[];
      const snapshot = prs.map((pr) => `${pr.number}@${pr.updated_at}`);
      const cursor = ctx.state.get() as { seen?: unknown } | undefined;
      const previous = cursor?.seen;
      ctx.state.set({ seen: snapshot });
      if (!Array.isArray(previous)) return; // cold start: baseline only
      const known = new Set(previous.map(String));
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
- **Non-erasable TypeScript** — Node strips types without transforming them;
  avoid `enum`, `namespace`, parameter properties and `import =`, and use
  `import type` for types from `pi-pretty-task/wake-source`.
- **Undeclared dependency** — a third-party import resolves only from
  `node_modules/` under the work directory; add it to that directory's
  `package.json` (`dependencies` or `devDependencies`) so the next
  `/pretty-task-reload-sources` or `/reload` installs it. If npm fails, the
  warning appears in the reload report and the next reload retries.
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
  source instance only when no other loop in the session listens to it.
- **Secrets in `params` or `.params.json`** — params are ordinary record data:
  `loop_list`, the panel and presence files show them, and the source config
  file is plain text often committed. Keep tokens in environment variables (or
  read them inside `watch()` from a credentials file via `ctx.dir`); use params
  and source config only for non-secret configuration such as a repository or
  folder name.
- **Source config is not watched** — editing `<stem>.params.json` does not apply
  live; run `/pretty-task-reload-sources` (or `/reload`). A malformed config
  skips the source with `invalid-config` and the config path in the reason; fix
  it and reload. Only top-level keys shallow-merge — a loop's nested object
  replaces the config's nested object whole.
- **Own timers** — `setInterval` outlives `stop()` and keeps the process alive;
  `ctx.poll` handles overlap skip, failure backoff and timer cleanup.
- **Untrusted or edited project source** — a project source never runs before
  `/pretty-task-trust-source`, and any edit invalidates the recorded hash until
  the command is run again. Do not put credentials in the project source tree.
- **Duplicate id** — only one source per id is kept (built-in > user > project);
  the loser is skipped and announced. Keep ids short, lowercase and hyphenated
  because they appear in tool arguments, the wake text and state file names.
