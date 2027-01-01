# pi-pretty-task

Background processes and scheduled agent wake-ups for [pi](https://github.com/earendil-works/pi), behind one panel.

[![verify](https://github.com/mystery4f/pi-pretty-task/actions/workflows/verify.yml/badge.svg)](https://github.com/mystery4f/pi-pretty-task/actions/workflows/verify.yml)
[![npm](https://img.shields.io/npm/v/pi-pretty-task.svg)](https://www.npmjs.com/package/pi-pretty-task)
[![license](https://img.shields.io/npm/l/pi-pretty-task.svg)](LICENSE)
![node](https://img.shields.io/node/v/pi-pretty-task.svg)

A build that takes six minutes. A watcher that runs all afternoon. A loop that wakes the model every ten minutes. They all land in the same list — readable, searchable, stoppable — and the output is still on disk when the turn is over.

![A long command blocks the front; Enter starts the turn, the build runs in the front, ctrl+shift+b moves the call to the background, and a task card arrives with its id; Shift+↓ opens the task panel, Enter opens the task log, r follows the task output, and the finished line carries exit 0; f filters the list, the filter keeps only failed tasks, / searches the visible tasks, and alt+q leaves the search with the query kept — demo fixture data](https://raw.githubusercontent.com/mystery4f/pi-pretty-task/main/docs/preview.gif)

## Quick start

```bash
pi install npm:pi-pretty-task
```

Requires pi `^1.9.0` and Node `>= 22.19`. A local checkout works too: `pi install ./path/to/pi-pretty-task`, or `pi install git:github.com/mystery4f/pi-pretty-task` for the latest `main`.

Open the panel with `/pretty-task-tasks` or `Shift+↓`, then start a task from a pi session:

```text
pretty_task_bg_run command: "npm run build", name: "build"
```

The task id comes back at once and the ending wakes the session; pass `wait: true` when the next step needs the result in the same call.

## What it manages

| Record | What it is |
|---|---|
| **Task** | A long-lived shell command in the background, watched, with its whole process tree killable. Output goes to a file, so "what did it print?" survives the turn. |
| **Chain** | A command queued behind another task or chain instead of started now. A step is `waiting` and starts only after the step ahead exits 0; a failing step leaves later steps `skipped`. The chain page shows every step in run order, a `›` on the running one, and the child record each step became ([ADR-0013](docs/adr/0013-chain-is-a-task-kind-holding-a-queue.md)). |
| **Loop / Iteration** | Wake the LLM on a schedule with a preset prompt (`30s`/`10m`/`2h`, or five-field cron such as `0 9 * * 1-5`), and record every tool call of the turn that follows. A command loop has no iterations to record, so it keeps its fires instead: each with its outcome, exit code, duration and size, newest first. |
| **Wake source** | A TypeScript module or built-in source that reports events to event loops. |

A scheduled fire that comes due while the previous one still runs is skipped and counted, never queued; an event loop holds the newest five pending keys instead and fires one catch-up wake after the turn settles, with a 30-second floor between wakes. Ids say their kind on sight: `bg-` runs a command, `lp-` wakes the assistant, `lc-` runs a command on a schedule, `ev-` wakes on an event source, `ch-` is a chain.

<details>
<summary>Loop behavior and screenshots</summary>

A fire that made no tool call prints its `0 calls` as a fact, and two in a row are marked — a turn that read files and thought before acting is not a stall on its first occurrence.

A turn pi is retrying after a provider error says so — `retry 2/4 · 529` on the loop row, and a Retry field on the iteration page. When the provider finally gives up, that fire is counted: the loop keeps the error, the time and a run of consecutive failures, its row counts the run (`2 failed` beside the fire count) and its page prints the error the provider gave up with and reads that fire as `failed` rather than `completed`, and its next wake is pushed back instead of hammering a provider that is down — while a turn you stopped yourself counts for nothing. Wakes wait for an idle agent instead of interrupting a turn. A command loop that exits with one of the codes you declared as a signal is `signalled`, not failed: it keeps its schedule, and wakes you once per raised condition instead of once per fire.

Rules: [ADR-0001](docs/adr/0001-loop-wakes-llm-not-shell.md) (a fire is a turn, not a shell command), [ADR-0006](docs/adr/0006-cron-alongside-intervals.md) (cron beside intervals), [ADR-0007](docs/adr/0007-iteration-history-cap-and-restart-repair.md) (history cap and restart repair), [ADR-0009](docs/adr/0009-wakes-wait-for-idle-and-bind-their-turn.md) (wakes wait for idle), [ADR-0015](docs/adr/0015-loop-row-carries-a-fire-strip.md) (the fire strip), [ADR-0017](docs/adr/0017-overlap-skips-and-failures-back-off.md) (overlap skips, failures back off), [ADR-0018](docs/adr/0018-signal-outcome-and-minimum-fire-gap.md) (signal outcome and the minimum gap).

![A task opened: npm run dev under way, its output tail refreshing once a second](https://raw.githubusercontent.com/mystery4f/pi-pretty-task/main/docs/preview-tail.png)

![A chain opened: build, then release:test both done, release:publish still waiting](https://raw.githubusercontent.com/mystery4f/pi-pretty-task/main/docs/preview-chain.png)

![Two loops start from one prompt — two loops are created from one prompt, the prompts run on every schedule, and a loop wake leaves a card in the transcript; The loops tab lists every schedule, a prompt loop keeps its fire strip, loops share one list, the prompt loop page holds its fires, an iteration lists its tool calls, and a command loop records every fire — demo fixture data](https://raw.githubusercontent.com/mystery4f/pi-pretty-task/main/docs/preview-loops.gif)

![In this demo the prompt asks for GitHub mentions, an event loop listens to a wake source, and the github event wakes the loop; Wake sources sit above event loops, scheduled and event loops share one list, the selected row shows its source, the event loop names its wake source, w opens a built-in source, and Tab switches to a custom source — demo fixture data](https://raw.githubusercontent.com/mystery4f/pi-pretty-task/main/docs/preview-sources.gif)

</details>

Deliberately not here: subagent/delegate/fusion tools, monitors-with-shell, workflow/orchestration families, provider-attested runs. See [docs/scope-v1.md](docs/scope-v1.md).

## Why use it

| You want to… | Use |
|---|---|
| Start a build, dev server or watcher and keep talking to the agent | `pretty_task_bg_run` |
| Wait for it without sleeping, polling or burning a turn | `pretty_task_bg_wait` |
| Read what it printed — or only what is new since last time | `pretty_task_bg_logs`, add `follow` |
| Find the one error in 40 MB of output | `pretty_task_bg_grep` |
| Stop it *and* its children, not just the parent pid | `pretty_task_bg_kill` |
| Run something after another job succeeds, instead of now | `pretty_task_bg_run` with `after` |
| Get a command's exit code and output tail in one call, without a second round trip | `pretty_task_bg_run` with `wait: true` |
| Keep a one-shot from surviving a `/reload` | `pretty_task_bg_run` with `onReload: "detach"` |
| Wake the agent on a schedule — interval or cron | `pretty_task_loop_create` |
| Fire that wake once more, now, without moving the schedule | `pretty_task_loop_fire` |
| Find out what that wake-up actually did | `pretty_task_loop_list` with an id (event loops include recent wake history) |
| Wake it only when something actually happened | `pretty_task_loop_create_event` (`listen: true` arms it at once), or follow it with `pretty_task_loop_listen` |
| Stop listening again without deleting the loop | `pretty_task_loop_unlisten` |
| Read the full detail behind one event key | `pretty_task_wake_detail` |
| Just look at everything | `/pretty-task-tasks` or `Shift+↓` — the same door the status line prints |

## The panel

Opens with `/pretty-task-tasks` or `Shift+↓`. Three tabs — processes, loops, chains — plus six filters (`all`, `running`, `failed`, `done`, `signal`, `guard`). It opens on `all`, so a session whose work has all ended still shows its rows; `f` narrows the list. The filter keeps the reason on the row — a failure keeps its exit code and its runtime — and the header counts what the filter left out, so a narrowed list never reads as an empty session.

List keys: `↑/↓` select, `Enter` open, `w` wake history, `k` stop, `a` stop all, `f` cycle filter (`all`/`running`/`failed`/`done`/`signal`/`guard`), `o` toggle other sessions' records, `R` rerun, `c` show the output path, `/` search, `s` open settings, `x` close from the list, `1/2/3` pick a tab, `alt+q` close from anywhere (the first press leaves search mode).

Detail keys: `↑/↓` scroll, `r` follow the log, `←` back to the list, `k` stop the one that is open, `R` rerun, `c` show the output path, `S` save the command as a template (named after the task id, without its `cwd`; a name the target file already has is refused), `1/2/3` pick a tab, `alt+q` close.

```text
↑/↓ · Enter logs · k stop · w source · f filter · o others · 1/2/3 tabs · / search · R rerun · a stop all · s settings · alt+q close
```

Search matches the name, the command and a loop's prompt at once, and keeps filtering after `alt+q` leaves the box.

![The /pretty-task-tasks panel: every process, loop and chain in one list, with the dev server's row still growing](https://raw.githubusercontent.com/mystery4f/pi-pretty-task/main/docs/preview.png)

<details>
<summary>Panel screenshots: filters, search, settings, summary card</summary>


The settings page (`s`) shows one line per setting — name and effective value — generated from that JSON Schema: the `All` tab draws group headings, the search field sits at the right end of the tab line, and the selected row is an accent bar plus a bold name rather than a full-row highlight. Byte, second and day values read as `20.0 MiB`, `120s`, `14d`; the raw values stay in the layer line. The selected row's description sits in a fixed pane at the bottom, below a divider, and names the four layers, the environment variable that owns the value, and a warning when one shadows the file — it never follows the cursor. Keys: type to filter, `↑/↓` select, `Tab`/`Shift+Tab` walk the tabs (`All`, `Process`, `Notifications`, `Shell`, `Shortcuts`, `Templates`), `ctrl+t` switch target file (`project` / `agent`), `Enter` toggle a value or edit it, `alt+r` reset the selected setting by deleting it from the target file (or remove the template under the cursor on `Templates`; works while editing too), `←`/`Esc` back to the list, `alt+q` close.

![The settings page: tabs with the search field at the right end, group headings, the selected row marked by an accent bar, and its description](https://raw.githubusercontent.com/mystery4f/pi-pretty-task/main/docs/preview-settings.png)

With the panel closed, a rounded card stands above the editor: one summary line says how many records are running, how many command loops have a raised signal, how many have ended, and the way back in. Left-click the card to unfold the eight most recently changed records — status, exit code and badges in the same words `/pretty-task-tasks` uses — and click again to fold it back. The card is a pi widget in the `pi-pretty-task` slot, so it follows the terminal theme and another extension cannot take it, and it reprints after every change the extension makes.

![The summary card above the editor: a framed line reading 9 running · 1 signal · 9 finished](https://raw.githubusercontent.com/mystery4f/pi-pretty-task/main/docs/preview-status.png)

</details>

### Wake sources area

The loops tab includes event loops. Each event-loop row shows its wake source and whether this session is listening; the list's **Wake sources** area above the rows is one compact summary line: how many sources were discovered, how many are listening, any `pending`, `skipped`, `failed` or `notice` states, and a trailing `w details` hint. Press `w` to open the source page, which shows each source's state (`found`, `pending confirmation` (a project source waiting for trust), `skipped: reason` or `load failed: reason`), its listeners (shown with their effective params when the instance has any, including source defaults), last event time, last error and any `exclusive` warning. Presence records whose process is gone are cleaned up before they are shown; there is no lock or heartbeat field. A source declaring `exclusive: true` gets ` · exclusive` after its state, and if another session is listening to it a warning line says so on the source page — the source remains listed and listening still works.

Press `w` on the list to open the selected event loop's source history (or the first source when no event loop is selected): each source event appears newest first with its time, key and every loop's outcome (`woke`, `merged`, `deduped`, `pending`, `dropped` or `invalid`), and `Tab`/`Shift+Tab` walks the discovered sources. The same history lives in an event loop's detail page under **History**, filtered to that loop. On the source page, `↑/↓` and `PageUp`/`PageDown` scroll, `Tab`/`Shift+Tab` switch source, and `←`/`Esc` go back to the list.

Every image on this page is rendered from the shipped `TasksPanel` itself, not a mock-up: `npm run preview` drives the built components inside a deterministic pi-style shell, so a change in `src/ui/panel/` shows up in the next run instead of drifting away from the picture. The main animation replays a captured task record; all animations and the stills built from the sample scenario carry a `demo fixture` badge.

## What lands in the transcript

Three cards, one per kind of event, so a reader scrolling back does not have to open `/pretty-task-tasks` to know what happened:

- `task-finished` — status, name, id, duration, exit code, the reason if there is one, and the last lines of output.
- `loop-signal` — a command loop's fire that raised its condition, with the report it printed.
- `loop-wake` — the prompt a fire delivered, exactly as the loop carries it.

Each is a session message — the model reads the same facts — and each renders from its `details`, never from prose. A fourth card, `task-detached`, is a session entry rather than a message: it records a command moved out of the front, and it is described under [Letting a foreground command go](#letting-a-foreground-command-go).

![Three cards in a row: a failed task with its output tail, a signalled command loop with its report, and the prompt one wake delivered](https://raw.githubusercontent.com/mystery4f/pi-pretty-task/main/docs/preview-cards.png)

## Usage

```text
pretty_task_bg_run    command: "npm run build", name: "build"
pretty_task_bg_run    command: "npm test", wait: true, waitSeconds: 240
pretty_task_bg_run    command: "node repair.js", onReload: "detach"
pretty_task_bg_status id: "bg-4xq81"
pretty_task_bg_logs   id: "bg-4xq81", follow: true
pretty_task_bg_grep   id: "bg-4xq81", pattern: "error"
pretty_task_bg_wait   ids: ["bg-4xq81"], timeoutSeconds: 120
pretty_task_bg_kill   id: "bg-4xq81"

pretty_task_loop_create schedule: "10m", prompt: "Check the deploy and report drift."
pretty_task_loop_create schedule: "0 9 * * 1-5", command: "npm run nightly"
pretty_task_loop_create schedule: "10m", prompt: "Check the deploy and report drift.", guard: { path: ".pi/deploy-ready" }
pretty_task_loop_create schedule: "10m", prompt: "Handle new mail.", guard: { command: "bash scripts/inbox-has-new.sh", notifyExitCodes: [1] }
pretty_task_loop_update id: "lp-9f3kd", action: "pause"
pretty_task_loop_update id: "lp-9f3kd", prompt: "Check the deploy, and report only drift."
pretty_task_loop_fire   id: "lc-7k2m9"
pretty_task_loop_list   id: "lp-9f3kd"
pretty_task_loop_delete id: "lp-9f3kd"
```

`pretty_task_loop_update` also takes `resume`, `complete`, `rearm` (recompute the next fire from now on the same schedule, the way back onto a slot after a backoff) and `clear-signal` (drop a raised condition you have already dealt with, without waiting for a healthy round). `pretty_task_loop_fire` runs one fire of a command loop or an event loop immediately without spending a schedule slot or touching the failure streak.

Stopping means the whole process tree, not just the parent pid.

<details>
<summary>How a tree is stopped</summary>

On POSIX: SIGTERM, a grace period, SIGKILL, then a poll until the process group is really gone — grandchildren included. On Windows that is `taskkill /PID <n> /T`.

</details>

## Waiting inside the call

`pretty_task_bg_run` normally answers as soon as the process is running. With `wait: true` it stays open instead and answers when the command ends: the status, exit code and kill reason, then the last 200 lines of its output. Either way it is the same task — recorded, listed in the panel, counted against `maxRunningTasks` from the first millisecond — so nothing here waits for a record to appear first.

When the command's result is what the next step needs, pass `wait: true` and the call answers with the ending; `waitSeconds` caps the wait and defaults to 120 seconds, so a guess that is too short returns once with how far the task got, and the task keeps running and still wakes the session when it ends. When you have other work to start this turn, leave the wait off: the task id comes back at once and the task's ending wakes the session. Work that ends in seconds belongs in `bash`, not in a task. A command that never ends — a dev server, a watcher — is started once with the wait off and read with `pretty_task_bg_logs follow`, never as `tail -f` in a task. A `pretty_task_bg_wait` on the task your own previous call started is always the wrong shape: that wait belonged inside the run.

Nothing streams while the call waits; the panel already shows the growing output, and a second copy in the transcript would cost the same bytes twice. Three ways out early: Esc ends the wait and leaves the task running, the same way `pretty_task_bg_wait` does; `waitSeconds` (1–600) is the caller's own deadline, and passing it ends only the wait — the task is untouched and the answer says so, which is what makes it different from `timeoutSeconds`, where the whole tree stops and the call answers with the ending that says `timeout`; `ctrl+shift+b` lets the call go: it answers with what it had captured plus `↪ moved to bg-…` — no exit code, because none exists yet — and the press leaves the same detach card in the transcript that a foreground detach leaves. Leaving `waitSeconds` out gives the wait 120 seconds; a queued step cannot be waited for at all, because `after` together with `wait` is refused before anything starts.

A detach closes the front for a minute. In that minute a foreground command, a `wait: true` call, and any `pretty_task_bg_wait` are refused, and the refusal is the reminder itself — it names what just moved, why, and how many seconds are left — because a long command started right after one was moved would only be moved the same way. Read the task's output with `pretty_task_bg_logs` (without `follow`) when you need the tail. The receipt of the detach ends with the same rule. Background starts are never refused: putting work in the background is the answer, not the problem. A `!` command you type yourself is not refused: the minute guards the model's next moves, not the person at the keyboard.

The rule above ships as part of the plugin's usage spec, injected into the system prompt as one `<pretty-task>` section, so it is in every session that holds these tools without anyone writing it into a config file, and it is the only copy: a tool description says what that tool does, a parameter description says what that parameter means here, and everything that spans calls lives in the spec. The section is written into the prompt in place, so it neither reorders what is already there nor invalidates the cached prefix. [ADR-0032](docs/adr/0032-usage-spec-is-a-system-prompt-section.md) records the three layers and the injection seam, [ADR-0028](docs/adr/0028-the-run-choice-rule-ships-with-the-plugin.md) the rule itself and the measurement it is judged by.

See [ADR-0025](docs/adr/0025-blocking-run-waits-inside-the-call.md), [ADR-0026](docs/adr/0026-a-detach-closes-the-door-for-a-minute.md) and [ADR-0027](docs/adr/0027-waitseconds-bounds-the-blocking-call.md).

## Letting a foreground command go

Three kinds of call can be waiting on you, and one key lets exactly one of them go. With `"adoptForeground": "on"` in `pretty-task.json`, the built-in `bash` tool — and your own `!` commands — run through this extension, so `ctrl+shift+b` moves the one command currently in front to the background instead of killing it. The call ends with the output it had captured and a `↪ moved to bg-…` line, and the command keeps running as an ordinary task: `pretty_task_bg_logs`, `pretty_task_bg_status`, `pretty_task_bg_kill` all work on it.

The key is `settings.shortcuts.release` (default `Ctrl+Shift+B`). It serves all three waiting kinds — an adopted foreground command, a `wait: true` call, and a running `pretty_task_bg_wait` — and first opens a multi-line editor for an optional message (`Ctrl+V` pastes clipboard text, Esc cancels, a blank message releases only). After the editor closes, it releases exactly one waiting call; a non-blank message is delivered as a steer message before the next LLM call. When the waiting call is an adopted foreground command, releasing it is the same move as the `ctrl+shift+b` detach described above; when it is a `wait: true` call, the call stops waiting and the task keeps running; when it is a `pretty_task_bg_wait`, the wait stops without touching the tasks it watches. With more than one candidate waiting, the press acts on none and says so.

Both triggers — the key and the deadline — end the call with the same shape and say which one it was (`ctrl+shift+b`, or `it had held the front for 91s`), so a model reading the transcript can tell a person's decision from a clock's. The move also leaves one card in the transcript naming the record and the trigger, so you learn it happened without opening `/pretty-task-tasks`; the card is part of the session, so it is still there after a reload, and it never enters the model's context.

![The detach card in the transcript, twice: once moved by ctrl+shift+b, once by the deadline — the record's id, how long it held the front, which trigger moved it, and the two commands that reach it](https://raw.githubusercontent.com/mystery4f/pi-pretty-task/main/docs/preview-detach.png)

`"foregroundTimeoutSeconds"` does the same on a timer, for the terminal you have already walked away from; `0`, the default, never moves anything. A call's own `timeout` still stops the tree — a timeout is a failure, not a move. The takeover is off by default because it re-registers pi's own shell tools; see [ADR-0020](docs/adr/0020-foreground-command-detaches-to-a-task.md).

The key also works with the takeover off: the other waiting kinds are a blocking run and a running `pretty_task_bg_wait`, which has nothing to do with adoption.

## A reload keeps them running

`/reload` throws the extension away and builds it again; a background task is not part of that. The load that leaves hands its running tasks to the load that arrives, so a build started before a reload is still `running` after it, a queued step still starts, and the ending is announced once — by the code that stayed. A notice that could not be sent before the swap goes out from the new load. Only the code that built a runtime takes it over: when the extension's own files changed in between, the old runtime is let go instead, and the arriving load treats what it finds the way a restart does. [ADR-0046](docs/adr/0046-reload-hands-a-runtime-to-the-load-that-stays.md) has the mechanism.

A command that must not survive a reload says so: `onReload: "detach"` ends it at the reload — the process tree is killed and the record is `killed` with `killReason: "shutdown"` and an error naming the reload — so a one-shot that rewrites files or hits a production endpoint never finishes under a session it did not start in. The default, `onReload: "handover"`, is the behavior above.

## Loops and unattended work

A prompt loop is a clock: every fire delivers a message into the session and starts one turn. That is enough to keep a long job moving overnight, provided the work has somewhere to live and the loop knows when to stop.

- Keep the work in a progress file, one item per line with an acceptance check on each. "`npm run test:unit` exits 0" can be finished; "improve the code" cannot.
- Put a closing contract in the loop's prompt: tick the item that finished, and when nothing is left call `pretty_task_loop_update id=<id> action=complete`.
- Fine-tune the wording without touching the schedule: every fire reads the loop's prompt file (the path `pretty_task_loop_list` prints, and the loop's page in `/pretty-task-tasks` shows along with its first three lines and when the file last changed), so an edit takes effect on the next fire and deleting the loop deletes the file. The same change goes through `pretty_task_loop_update id=<id> prompt="…"` when the agent is the one refining the wording: the loop keeps its id, fire count and iteration history, the text given at create time stays the seed the file falls back to, and a write that cannot land leaves the old text in place and says so in the reply.
- Always pass `maxFires`. It is the only stop that does not depend on the model's own judgement.
- Gate a loop that mostly finds nothing to do. `guard: { path: "…" }` lets a fire wake the session only while that file or directory exists — relative paths resolve against the session directory. `guard: { command: "…", notifyExitCodes: [1] }` asks the system instead: the command runs in the session's task directory before each fire, and the fire wakes the session only when the command exits with one of those codes (exit 0 is refused as a code — for a gate it means "nothing to do"). The run is capped at 10 seconds unless `timeoutSeconds` says otherwise, and a timeout refuses the fire. Whatever a passing run printed — the last 20 lines, up to 2000 characters, from `<loop-id>.guard.log` beside the loop's records — travels with the wake under `What the guard command printed before this fire:`, so the turn starts knowing what the command found. A refused fire is recorded instead of delivered (`refused: 12 in a row` in `pretty_task_loop_list`, `⏸ guard` on its row in `/pretty-task-tasks`, and a `guard` stop in the `f` filter), does not count as a fire, and never wakes the model; `maxFires` therefore still means wakes. Remove it with `pretty_task_loop_update id=<id> guard="off"`. Gates are checked when the fire is due — so expect up to one interval of lag after the condition appears — and every due gate of the session is checked at the same time, so one slow command does not delay the other loops. A command loop has no `guard`: its exit code is already the gate.
- An event loop is armed per session instead of on a clock: `pretty_task_loop_create_event` names a wake source and optionally passes a JSON object `params` as loop-only overrides (no secrets: params are stored on the loop, shown in lists and panels, and written into presence files), and `pretty_task_loop_listen` starts watching that source instance for this session (pass `listen: true` to `pretty_task_loop_create_event` to start watching in the same call); `pretty_task_loop_unlisten` stops this session's watch for that instance without deleting the loop. Event payload previews ride in escaped untrusted boundary blocks (bounded and never persisted on the loop record), and `pretty_task_wake_detail` reads one key's bounded detail from a source that defines `fetchDetail(key)`.
- Wake history is inspection-only: every event a source reports appends one entry recording its time, key and each loop's outcome (`woke`, `merged`, `deduped`, `pending`, `dropped`, `invalid`) without storing payload text, capped at the newest 500 entries per source and kept across restarts under `<agentDir>/pretty-task/history/`. A damaged history file reads as empty and history write failures never stop a wake; dedupe, pending keys and wake semantics do not depend on it. View it on an event loop's detail page (History section), in `pretty_task_loop_list` (a `history:` block for event loops), or in the panel's source page opened with `w`.
- The bundled `pretty-task-unattended` skill carries the whole recipe — the file shape, the exact contract text, and what to read the next morning. Ask for it in plain words ("run this unattended overnight") and it fills in the calls.

## Wake sources

Event loops wake only when a discovered wake source reports something: a built-in source ships with the package, or a TypeScript module (`sources/*.ts`) placed in a work directory. `pretty_task_loop_create_event` names the source, and `pretty_task_loop_listen` arms it for this session (pass `listen: true` at create to arm it in the same call).

> **Wake sources are experimental and unstable.** The source contract, config files, built-in sources, and event-loop behavior may change between releases without compatibility guarantees. If you hit a problem or have an idea, please [open an issue](https://github.com/mystery4f/pi-pretty-task/issues/new) or send a [pull request](https://github.com/mystery4f/pi-pretty-task/pulls).

### Quick guide

Built-in GitHub sources need no source file. Authenticate `gh` first (`gh auth login`, or set `GH_TOKEN` / `GITHUB_TOKEN`), then create an event loop naming the source and arm it in the same call:

```text
pretty_task_loop_create_event source: "github", prompt: "Check new GitHub notifications and decide what needs action.", listen: true
```

`github-pr` and `github-issue` work the same way. `pretty_task_wake_sources` shows the discovered sources and whether a loop is listening.

For a custom source:

- Put `~/.pi/agent/pretty-task/sources/<name>.ts` at user level (loaded automatically), or `<project>/.pi/pretty-task/sources/<name>.ts` at project level (needs `/pretty-task-trust-source` before it runs).
- Default-export a factory; the minimal shape is:

```ts
import type { WakeEmit, WakeSource, WakeSourceContext } from "pi-pretty-task/wake-source";

export default (ctx: WakeSourceContext): WakeSource => ({
  id: "my-source",
  describe: "What this source watches",
  watch(emit: WakeEmit, signal?: AbortSignal) {
    ctx.poll(60_000, async () => {
      // check the outside world; call emit({ key: "unique-key" }) for something new
    });
  },
  stop() {},
});
```

- Run `/pretty-task-reload-sources`, inspect `pretty_task_wake_sources`, trust a project source with `/pretty-task-trust-source`, and try `/pretty-task-test-source <id> --listen 5` before creating the loop: `pretty_task_loop_create_event source: "<id>", prompt: "...", listen: true` (optional `params: {...}`).
- Declare third-party dependencies in that work directory's `package.json`; the plugin installs them on reload. Sibling `<stem>.params.json` and `<stem>.autostart.json` files are described below, and the bundled `pretty-task-sources` skill has the full contract and examples.

### Built-in GitHub sources

Three GitHub wake sources ship with the package and need no source file:

- `github` — polls unread notifications (mentions, review requests, assignments, comments and CI activity, skipping `subscribed` noise).
- `github-pr` — polls pull requests involving you.
- `github-issue` — polls issues involving you.

All three use the authenticated `gh` CLI every 120 seconds; a cold start records a baseline and later wakes use keys such as `github:notification:<id>:<updated_at>` and `github:pr:<owner>/<repo>#<number>:<updated_at>`. Listening to both the notification source and a search source can wake twice for the same event; pick the one you want. They take no params file, autostart file, loop params or trust step. See [ADR-0073](docs/adr/0073-built-in-github-wake-source.md) and [ADR-0074](docs/adr/0074-built-in-github-pr-and-issue-sources.md).

### Custom sources

A wake source is a TypeScript module (`sources/*.ts`) placed in a work directory:

- `~/.pi/agent/pretty-task/sources/*.ts` — user level, loaded automatically.
- `<project>/.pi/pretty-task/sources/*.ts` — project level, trusted per file content with `/pretty-task-trust-source`.

Each work directory carries a `package.json` for third-party dependencies (installed on reload when its declaration changes) and a generated `tsconfig.json` that maps `pi-pretty-task/wake-source` to the plugin's types; discovery, the `ctx` contract and dedupe are described in [ADR-0056](docs/adr/0056-wake-sources-are-zero-import-factories.md) and [ADR-0057](docs/adr/0057-wake-sources-are-typescript-workspaces.md), the optional `AbortSignal` passed to `watch(emit, signal)` in [ADR-0060](docs/adr/0060-wake-source-watch-takes-an-abort-signal.md), per-session arming in [ADR-0036](docs/adr/0036-a-trigger-source-is-armed-per-session.md); the bundled `pretty-task-sources` skill walks through writing one.

A source may declare optional `exclusive: true` for a fixed local listening port, an external single-session/connection limit, or a local device/file lock; ordinary outbound polling, WebSocket and IMAP sources do not declare it and the plugin never infers exclusivity from IP or port. The declaration is only a hint: when another session already listens to the same exclusive source, the panel, `pretty_task_loop_listen` and `/pretty-task-test-source` show a notice, without locking or blocking ([ADR-0062](docs/adr/0062-exclusive-wake-source-is-a-hint-not-a-lock.md)).

<details>
<summary>Source params, autostart declarations, wake bus, and inspection details</summary>

A source file may put fixed default params in a sibling `<stem>.params.json` — a top-level plain JSON object of pure JSON values, canonicalized to at most 4096 bytes, with no credentials. On load the source defaults and the loop's `params` are shallow-merged at the top level (loop keys win; nested objects and arrays are replaced whole), producing the effective params passed as `ctx.params` and selecting the source instance (for example `<stem>.params.json` `{"folder":"inbox","limit":20}` with a loop's `params` `{"limit":50}` yields `{"folder":"inbox","limit":50}`): distinct canonical effective params get their own factory call, watch, state and presence entry, while a loop with no `params` reuses the source's default instance; without a config file and without `params` the old parameterless instance is unchanged, and a config file's `{}` is still a params instance. The config is read only on source load and explicit source reload, never watched; a missing file is normal, and a malformed or too-large one skips just that source as `invalid-config` with the config file path while other sources keep loading. Config files are data, not code: they are not part of a project source's trust hash (only the `.ts` hash is), and editing one takes effect on the next reload without re-trusting the source. Never put credentials in the config file or loop `params`; keep tokens in environment variables or in a credentials file beside the source that `watch()` reads through `ctx.dir`.

A source can carry a sibling `<stem>.autostart.json` — a strict-JSON declaration (`when: { env?, path? }` plus a `loop` with the `pretty_task_loop_create_event` fields) that makes a fresh session create and arm an event loop on that source at `attach` and at the end of every source reload when its condition holds (`env` set and non-empty, or `path` present relative to the session directory; both present means both must hold, absent means always). A met condition creates the loop and starts listening (an existing `running` loop that is not listening is armed; `paused`/`completed` ones are left alone); an unmet one unlistens a listening matching loop but keeps its record. The file is pure data, read beside the source and outside the trust hash, and an invalid one never skips the source — it shows as `autostart: invalid (reason)` in `pretty_task_wake_sources` and the log. Editing the file only affects loops created afterwards; deleting it turns an auto loop into an ordinary one, and deleting the loop while the declaration still holds rebuilds it on the next reload — to stop for good, delete the declaration or make `when` false ([ADR-0070](docs/adr/0070-source-autostart-declaration.md)).

A file-backed source may also implement optional `autostartWhen(context: { cwd }) => boolean | Promise<boolean>` on its base source object ([ADR-0071](docs/adr/0071-source-defined-autostart-conditions.md)): the host calls it only on `attach` and at the end of `reload`, only when a valid declaration exists, and only on the base (fixed-params) instance — never during discovery and never on a `loop.params` instance, so changing `params` does not change the result. The condition is the conjunction of the sidecar `when` and this method; only a real boolean counts, `throw new Error(…)` supplies the reason, and any non-boolean, throw, rejection or 3-second timeout counts as unmet while logging `could not evaluate autostart condition for <sourceId>: <reason>` and showing the reason as `autostart.problem`; the source itself stays loaded and watchable.

With `settings.wakeBus.enabled` on (off by default), one background wake bus per `agentDir` holds the single `watch()` for shared sources and fans events out to each subscribing session, which keeps its own cursor and 200-key dedupe ring; an `exclusive: true` source becomes a real claim there, refusing a second session with `exclusive-claimed` until the holder unlistens or disconnects, and the bus exits 30 seconds after its last client ([ADR-0064](docs/adr/0064-machine-wide-wake-source-event-bus.md)). An optional payload on an event is shown as a bounded, escaped `<wake-event … trusted="false">` block in the wake prompt (strings kept as-is, other values pretty JSON, oversized previews truncated and marked, 6000 characters across a merged wake, never stored on the loop record, never part of dedupe). `pretty_task_wake_detail` fetches one key's fuller bounded detail from a source's optional `fetchDetail(key)`, shown as `<wake-detail … trusted="false">`; see [ADR-0058](docs/adr/0058-wake-event-payload-and-detail-fetch.md). `pretty_task_wake_sources` lists every discovered source for this session — `found`, `pending confirmation`, `skipped: reason` or `load failed: reason` — with its layer, file, effective params, listeners, watch (`watch: bus` or `watch: local`, plus the reason while the bus is on), last event, last error and next step, using the same read-only source view as the panel and `/pretty-task-test-source`.

Sources load through Node's native type-stripping `import()` — the wake bus daemon has no transpiler — so a CommonJS dependency's named import (for example `import { trim } from "lodash"`) can fail there with `Named export … not found`; a failed bus subscribe falls back to a session-local watch, which the `watch:` row reports with the reason, and session-side wake diagnostics append to `<agentDir>/pretty-task/wake.log`.

</details>

### Source commands

- `/pretty-task-reload-sources` re-reads sources without `/reload`, checks both work directories, creates or refreshes their generated `package.json`/`tsconfig.json` when needed, and installs declared dependencies; the reload report lists config updates and install outcomes, with a failed install shown as a warning and retried on the next reload.
- `/pretty-task-trust-source` records trust for a project source, and editing a trusted project source invalidates that trust until it is confirmed again.
- `/pretty-task-test-source <id>` prints one source's read-only view from the same data as the panel — id, layer, file, `describe`, state with code and reason, listeners, last event and last error — and adds the next step for `pending confirmation`, skipped or failed entries (and for an unknown id, the discovered names). It never imports a pending source or starts `watch()`, though the first read of a session may load sources and install workspace dependencies. Add `--listen <seconds>` (1–600) to run `watch()` in a fresh temporary context with in-memory state and capped event/log/notify output: it warns first that the source may make real network/API calls or read credentials beside the source, never advances the real cursor or dedupe windows, never wakes a loop, and calls `stop()` once with at most a 5-second wait before discarding the temporary state. An `exclusive: true` source with another session already listening gets the same non-blocking `Notice: …` in the panel, in `pretty_task_loop_listen`'s result, and in `/pretty-task-test-source` (read-only and `--listen`).

## Bundled skills

Three skills ship with the package and are offered by name:

- `pretty-task-unattended` — the overnight recipe above.
- `pretty-task-templates` — adding or changing a command template — what the file must contain, which of the two files wins, and that an edit applies to the next call without `/reload`.
- `pretty-task-sources` — writing or debugging a wake source — the TypeScript factory contract, dependency installation and generated work-directory config, key rules, mail and pull-request examples, the trust gate, and how to verify through reload, the panel and loop list.

## Tools

### Background processes

| Tool | What it answers |
|---|---|
| `pretty_task_bg_run` | Start a command, with `wait: true` to answer only when it ends; also starts a chain step with `after`, or a named template with `template`; `onReload: "detach"` ends it at a reload instead of handing it over |
| `pretty_task_bg_status` | Status, elapsed time, working directory, kill reason |
| `pretty_task_bg_logs` | The output tail, or `follow` for only what arrived since the last read |
| `pretty_task_bg_grep` | Matching lines of the whole output file |
| `pretty_task_bg_wait` | Wait for one or more tasks (`ids`, `mode: "all" \| "any"`) up to 600 seconds and return the final view and output tail of each |
| `pretty_task_bg_kill` | Stop the task and every process it started |

### Loops and guards

| Tool | What it answers |
|---|---|
| `pretty_task_loop_create` | A schedule: an interval, a cron expression, or a command that runs on it. A prompt loop also takes a `guard` — a path or a command — that decides whether its fire wakes the model |
| `pretty_task_loop_list` | The loops, or one loop's fires and the tool calls of each iteration; an event loop also lists its recent wake history |
| `pretty_task_loop_update` | Pause, resume, complete, retune the schedule, replace the prompt, replace or drop the guard, rearm, or clear a raised signal |
| `pretty_task_loop_fire` | Run one fire of a command loop or an event loop right now, off the schedule |
| `pretty_task_loop_delete` | Delete a loop, its prompt file and its guard log |

### Event loops and wake sources

| Tool | What it answers |
|---|---|
| `pretty_task_loop_create_event` | An event loop: wakes when its wake source reports an event; `listen: true` starts watching at create; optional non-secret `params` selects a source instance |
| `pretty_task_loop_listen` | Start this session's watch for an event loop's source instance; with the wake bus enabled an exclusive-source conflict is refused (`exclusive-claimed`), otherwise it adds a non-blocking `Notice:` |
| `pretty_task_loop_unlisten` | Stop this session's watch for that source instance without deleting the loop |
| `pretty_task_wake_detail` | One event key's full bounded detail from a loaded wake source, wrapped as untrusted `trusted="false"` content; optional `loopId` selects the source instance when several loops share the source |
| `pretty_task_wake_sources` | The read-only inventory of every discovered wake source for this session: state, listeners, last event, last error and next step, plus an `autostart` field (`ok` with met/loopId/problem or `invalid` with a reason) when a `<stem>.autostart.json` sits beside it; never imports a pending source, starts a watch or writes state |

### Commands

| Command | What it does |
|---|---|
| `/pretty-task-tasks` | Open the panel |
| `/pretty-task-reload-sources` | Reload discovered wake sources without `/reload` |
| `/pretty-task-trust-source` | Trust a project wake source waiting in `pending confirmation` |
| `/pretty-task-test-source` | Inspect one wake source read-only (including an exclusive-source `Notice:` when another session is listening); add `--listen <seconds>` for a bounded isolated trial of `watch()` |

Every task's child process starts with `PYTHONUNBUFFERED=1`: Python block-buffers a piped stdout, so without it a running task's log would stay empty until the process ends and `pretty_task_bg_logs` would have nothing to show. The variable sits underneath a call's own `env`, so `env: {"PYTHONUNBUFFERED": "0"}` restores Python's buffering ([ADR-0034](docs/adr/0034-child-processes-get-pythonunbuffered.md)).

## Configuration

Every setting lives in a `pretty-task.json` file — `<project>/.pi/pretty-task.json` (`"settings"`) wins over `~/.pi/agent/pretty-task.json` (`"settings"`), and built-in defaults sit underneath — and can also be inspected and edited from the `/pretty-task-tasks` panel by pressing `s`. A value that cannot be honoured fails the extension load with the key or file name instead of silently falling back. Every file references one JSON Schema — `"$schema": "https://raw.githubusercontent.com/mystery4f/pi-pretty-task/main/src/config/pretty-task.schema.json"` — which is the single source the key list, the validation and the settings page are generated from (ADR-0079); any save the extension makes stamps the reference in as the first key, and a file without it loads silently.

| Key (`"settings"`) | Default | Meaning |
|---|---|---|
| `outputCapBytes` | `20971520` (20 MiB) | Output file cap; crossing it kills the tree with reason `output_cap` |
| `maxRunningTasks` | `20` | Running process records per session, children and steps included |
| `notify` | `on` | Write an OSC 9 notification to the terminal when a task ends |
| `retentionDays` | `7` | Session directories older than this are pruned at startup (requires `/reload`) |
| `shell`, `shellPath` | `bash` | Windows shell (`cmd`, `bash`) and its absolute path; `bash.exe` comes from Git for Windows — the one pi was started from, then the `git` on PATH, the registry, the usual install dirs, then PATH |
| `posixShell`, `posixShellPath` | `bash` | POSIX shell (`inherit`, `bash`, `sh`) and its path |
| `adoptForeground` | `off` | Run pi's `bash` tool and `!` commands through this extension, so the command in front can be moved to a task; the `powershell` tool it registers has no such move (requires `/reload`) |
| `foregroundTimeoutSeconds` | `0` | Seconds before the command in front is moved to the background by itself; `0` never moves; either trigger says which one it was, once, in the tool result and on a card |
| `settings.shortcuts.tasks` | `Shift+↓` | Key that opens this panel; recorded by pressing it on the settings page, printed the way `/hotkeys` prints it (requires `/reload`) |
| `settings.shortcuts.release` | `Ctrl+Shift+B` | Key that releases one waiting call (an adopted foreground command, a `wait: true` call, or a `pretty_task_bg_wait`); opens an optional message editor first — Ctrl+V pastes, Esc cancels, blank releases only, and a non-blank message is delivered as a steer message before the next LLM call (requires `/reload`) |
| `panelHeight` | `20` | Fixed rows the list and settings pages draw (10–60); a shorter pane wins |
| `panelPosition` | `editor-slot` | Where the panel opens: `editor-slot` inline in the editor or `overlay` centered over the task; changing it closes and reopens the panel on the settings page |
| `wakeBus.enabled` | `false` | Use one machine-wide wake source watch shared across sessions, with per-session cursors and exclusive-source claims; requires `/reload` |

<details>
<summary>Notifications, templates, shortcut syntax, and reload rules</summary>

The OSC 9 notification rings once per task and only on an ending: `completed`, `failed`, `killed` and `interrupted` write `\u001b]9;<name> <status>\u0007`, a running or paused task writes nothing, and `"notify": "off"` silences all of it. A terminal that ignores OSC 9 shows nothing at all, which is why the same ending is also a card.

Command templates and `"settings"` share `<project>/.pi/pretty-task.json` and `~/.pi/agent/pretty-task.json`, project first. Editing settings from `/pretty-task-tasks` (`s`) writes atomically and preserves `"templates"` in the same file; the page groups its rows (`PROCESS`, `NOTIFICATIONS & RETENTION`, `SHELL`, `SHORTCUTS`, `WAKE BUS`, `PANEL`), and the two shortcut rows record the next keypress instead of asking for typed text — Enter saves it, Esc drops it. A template edit applies to the next `pretty_task_bg_run` call, while the startup-only settings (`adoptForeground`, `retentionDays`, `shortcuts.tasks`, `shortcuts.release`, `wakeBus.enabled`) need `/reload` and the remaining settings update the live session immediately. `panelHeight` reshapes the open panel at once, while changing `panelPosition` closes and reopens it in the new slot, still on the settings page. The two keys accept pi’s own modifier names plus the three a keyboard prints — `option` for `alt`, and `cmd`, `command` or `win` for `super` — in any order; a value that is not a key, or two keys that resolve to the same press, fails the load instead of leaving a shortcut nothing answers to. They are written under `"shortcuts"`, one leaf each, and the older flat spellings (`tasksShortcut`, `releaseShortcut`) are refused with the move to make. The settings page also lists every template of the merged catalog with its command (`↓` past the last setting) and `d` removes the one under the cursor from the target file; the detail view's `S` saves a process's or command loop's command as a new template. Adding or changing a template by hand is covered by the bundled `pretty-task-templates` skill.

</details>

Full detail, including the resolution order, shell pairing, decoding order and per-call `cwd`/`env`: [docs/configuration.md](docs/configuration.md).

## Documentation

Start at [AGENTS.md](AGENTS.md) for the product model and rules, and [GLOSSARY.md](GLOSSARY.md) for the vocabulary. Scope and decisions live in [docs/](docs/) — [docs/scope-v1.md](docs/scope-v1.md) and the ADRs under [docs/adr/](docs/adr/) — and the index for all of it is the wiki page [`.llm-wiki/wiki/syntheses/pi-pretty-task-文档索引.md`](.llm-wiki/wiki/syntheses/pi-pretty-task-文档索引.md). The screenshots and how they are made: [docs/previews.md](docs/previews.md).

## Development

```bash
npm install
npm run verify    # check + lint + test
npm run build     # emit dist/
npm run preview   # build, then re-render only the images whose frame text changed
npm run preview -- --all   # force every image
```

`npm run check` typechecks without emit, `npm run lint` is Biome, `npm run test` runs vitest over both projects, `npm run test:unit` the pure half in seconds. Style is machine-enforced by `.editorconfig` + Biome; `dist/` is build output and is never committed. [AGENTS.md](AGENTS.md) has the full verification list.

`npm run preview` drives the built panel with scripted keystrokes in a headless browser and rewrites the images whose frame text changed, leaving the rest byte-identical; it needs a Chrome or Edge on the machine (`PREVIEW_BROWSER` points at another one). `npm run preview:dump --only <label>` prints the same frames as text without a browser. [docs/previews.md](docs/previews.md) covers the frames and the colours.

`npm run load-check` loads `src/index.ts` through pi's own extension loader and prints the errors the TUI shows only once at startup. Run it first when the `pretty_task_*` tools are missing after `/reload`: a `pretty-task.json` with an unknown key fails the whole extension on purpose, and nothing in the session record says why.

## Releasing

Published to npm by [.github/workflows/publish.yml](.github/workflows/publish.yml) when a GitHub Release is published. Steps, token requirements and the traps: [docs/releasing.md](docs/releasing.md).

## License

MIT
