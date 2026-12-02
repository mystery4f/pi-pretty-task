/**
 * The usage spec: how this plugin's tools relate to one another. It is injected
 * into the system prompt as one `<pretty-task>` section, and only when the
 * session actually holds one of these tools.
 *
 * Three layers, decided in ADR-0032 and described in AGENTS.md ("Tool text"): a
 * tool description says what the tool does, a parameter description says what
 * that parameter means, and everything that spans calls lives here. The text is
 * a compile-time constant on purpose: a timestamp, a count or a task list would
 * change every turn and turn every request into a cache miss (ADR-0028).
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

/** The tag the section is wrapped in: `<pretty-task>…</pretty-task>`. */
export const USAGE_SPEC_TAG = "pretty-task";

/** Every tool this plugin registers starts with this prefix. */
export const TOOL_NAME_PREFIX = "pretty_task_";

export const USAGE_SPEC = `PRETTY-TASK USAGE

These tools run a command in the background and wake this session on a schedule.

pretty_task_bg_run — start
- A command that ends in seconds is a bash call; do not give it a task record.
- Prefer not to wait. Once a task is running, do the work this turn still has and come back for the result; a start that waits in the same call buys nothing.
- Start in parallel. Commands that share no output directory, port or lock go out in the same turn, not one turn apart; serialise only what contends.
- A command that needs an earlier result goes behind that task with after, not between turns.
- Leave wait off unless that result is the next step and the command ends by itself inside the seconds you are willing to spend.

pretty_task_bg_logs — read the tail
- A task that is still running and you want to know where it got to: read the output tail.
- Only what arrived since your last read: one follow.

pretty_task_bg_grep — find one line
- Large output and all you need is whether one line, one error, is in it: search it instead of reading it.

pretty_task_bg_wait — wait for an earlier task
- The target is a task started in an earlier turn: a task this turn just started is waited for with wait: true, not here.
- The answer carries the output tail and, when the task has ended, its exit code.

pretty_task_bg_kill — stop
- Stop a task that is no longer needed, that holds a file or port the next step wants, or that blocks the next step.
- killed is an ordinary outcome: say in one line why it was stopped, then continue.

pretty_task_bg_status — the inventory
- Which tasks exist and what state one is in. No output.

pretty_task_loop_create — wake on a schedule
- Anything that must happen again while this session stays open is a loop, not a sleep.
- A prompt loop sends text into the session; a command loop runs a command. Give exactly one.

pretty_task_loop_list — the schedules
- How often each loop fires, how many times it has fired, when it fires next.

pretty_task_loop_update — change a loop
- Pause, resume, complete, retune the schedule, replace what a prompt loop says.

pretty_task_loop_delete — remove
- Delete the record with its history, not just its schedule.

pretty_task_loop_fire — run one fire now
- Run a command loop ahead of its slot. Only a command loop can be fired by hand.

Across the two families: one task carries one wake channel. A task a turn started is read by a turn; a task a loop started is read by that loop. An argument equal to its schema default is left out, not repeated.`;

/** What `attachUsageSection` needs of pi's `systemPromptOptions`. */
export interface SectionTarget {
  sections?: Record<string, string> | undefined;
  selectedTools?: readonly string[] | undefined;
}

/**
 * Put the usage spec into `options.sections`, in place.
 *
 * The record is mutated rather than rebuilt: pi orders the prompt by section and
 * diffs it against what the model already has, so a section that moves is a
 * changed prefix and a full re-pay. Writing the same key with the same text on
 * every run keeps both the order and the bytes stable, and a `/reload` or a new
 * session injects again through this same handler.
 *
 * Nothing is injected when the session holds none of these tools: a subagent
 * without them would pay for a spec that names calls it cannot make.
 */
export function attachUsageSection(options: SectionTarget): void {
  const { selectedTools } = options;
  if (!selectedTools?.some((name) => name.startsWith(TOOL_NAME_PREFIX))) return;
  const sections = options.sections ?? {};
  if (sections[USAGE_SPEC_TAG] !== USAGE_SPEC) sections[USAGE_SPEC_TAG] = USAGE_SPEC;
  options.sections = sections;
}
