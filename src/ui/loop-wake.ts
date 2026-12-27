/**
 * The loop wake: one session message per fire, carrying the loop's prompt.
 *
 * The prompt is the message content, not a description of the wake, because pi
 * delivers it as a follow-up that starts a turn. The text comes from the pump,
 * which read it from the loop's prompt file at fire time (ADR-0024), so the
 * record's seed can differ from what this wake says. `details` carries the
 * header facts for the renderer, so the transcript shows which loop fired and
 * how often without the model having to parse that from the prompt.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import type { ExtensionAPI, MessageRenderer } from "@earendil-works/pi-coding-agent";
import type { LoopFire } from "../tasks/loop/loop-tasks.js";
import { cardComponent } from "./card.js";

/** Custom message type the loop-wake renderer is registered under. */
export const LOOP_WAKE_CUSTOM_TYPE = "loop-wake";

export interface LoopWakeDetails {
  readonly id: string;
  readonly name: string;
  /** Raw schedule text as the user wrote it. */
  readonly schedule: string;
  /** One-based fire number. */
  readonly fire: number;
}

/** Send one wake for a due loop; the prompt becomes a new turn. */
export function sendLoopWake(pi: ExtensionAPI, fire: LoopFire): void {
  const details: LoopWakeDetails = {
    id: fire.task.id,
    name: fire.task.name,
    schedule:
      fire.task.kind === "event-loop" ? `event:${fire.task.trigger.source}` : fire.task.schedule,
    fire: fire.fire,
  };
  pi.sendMessage(
    {
      customType: LOOP_WAKE_CUSTOM_TYPE,
      content: fire.prompt,
      display: true,
      details,
    },
    { deliverAs: "followUp", triggerTurn: true },
  );
}

/** Draws one wake: the loop in the card's top edge, its prompt as the body. */
export const renderLoopWake: MessageRenderer<LoopWakeDetails> = (message, _options, theme) => {
  const details = message.details;
  if (details === undefined) return undefined;
  return cardComponent(
    {
      title: details.name,
      status: {
        label: "↻ loop fire",
        colour: "accent",
        id: details.id,
        meta: [details.schedule, `fire #${String(details.fire)}`],
      },
      // The prompt is the message content, so the card repeats it verbatim (ADR-0024).
      body: promptText(message.content).split("\n"),
    },
    theme,
  );
};

/** The prompt as text: a wake carries text, though the message type also allows images. */
function promptText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) =>
      typeof part === "object" && part !== null && "text" in part
        ? String((part as { text?: unknown }).text ?? "")
        : "",
    )
    .filter((text) => text !== "")
    .join("\n");
}
