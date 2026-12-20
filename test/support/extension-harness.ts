/**
 * Extension seam harness: a fake `ExtensionAPI` that captures what the extension
 * registers, and a fake tool context that stands in for one turn of a session.
 *
 * Tests drive the extension through the registered tools exactly as pi does, so
 * they observe the same tool results the model would see.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { join } from "node:path";
import type {
  AgentToolResult,
  EntryRenderer,
  EventBus,
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionToolContext,
  MessageRenderer,
  MessageRenderOptions,
  TerminalInputHandler,
  Theme,
  ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { createEventBus } from "@earendil-works/pi-coding-agent";
import type { Component, KeybindingsManager, TUI } from "@earendil-works/pi-tui";

import {
  createExtension,
  type ExtensionController,
  type TaskHandoverOptions,
} from "../../src/index.js";
import type { LoopFire } from "../../src/tasks/loop/loop-tasks.js";
import type { RunningProcess, StartProcessOptions } from "../../src/tasks/process/supervisor.js";
import { TEST_FOLLOW_POLL_MS, TEST_KILL_CONFIRM_MS, TEST_KILL_GRACE_MS } from "./processes.js";

/**
 * The process environment without this extension's own overrides. A machine-wide
 * `PI_PRETTY_TASK_*` — a developer's shell choice, say — must not decide what the
 * suite asserts; a test that wants one passes `env`, where it is visible.
 */
function inheritedEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!key.startsWith("PI_PRETTY_TASK_")) env[key] = value;
  }
  return env;
}

/** One turn's view of the session: its working directory and session id. */
export interface Turn {
  readonly cwd: string;
  readonly sessionId: string;
  /** pi's idle state for this turn; a shortcut runs in the turn it was pressed in. */
  readonly isIdle?: boolean;
}

/** One custom message the extension sent into the session. */
export interface SentMessage {
  readonly customType: string;
  /** Content flattened to text, whichever form the extension used. */
  readonly content: string;
  readonly display: boolean;
  readonly details?: unknown;
  readonly options: {
    readonly deliverAs?: "steer" | "followUp" | "nextTurn";
    readonly triggerTurn?: boolean;
  };
}

/** One `pi.sendUserMessage` call: the message and the delivery mode it asked for. */
export interface SentUserMessage {
  readonly content: string;
  readonly options: {
    readonly deliverAs?: "steer" | "followUp";
    readonly expandPromptTemplates?: boolean;
  };
}

/** One `pi.appendEntry` call: the custom type and the data the session persisted. */
export interface AppendedEntry {
  readonly customType: string;
  readonly data: unknown;
}

/** Knobs the tests need so no real timer or wall clock drives a loop. */
export interface HarnessOptions {
  readonly now?: () => number;
  /** Environment the extension reads its configuration from; defaults to
   * `process.env` without any `PI_PRETTY_TASK_*` override. */
  readonly env?: NodeJS.ProcessEnv;
  /** Tool calls one iteration keeps; omitted means the extension's default. */
  readonly iterationCallLimit?: number;
  /** Iterations one loop keeps; omitted means the extension's default. */
  readonly iterationHistoryLimit?: number;
  /**
   * `retry.maxRetries` as pi reports it through `getSettings`; omitted means the
   * harness reports no retry settings, the way pi looks before a settings file
   * sets them (ticket #47).
   */
  readonly maxRetries?: number;
  /**
   * Project root holding `.pi/pretty-task.json`; defaults to the harness turn's
   * cwd so a test never reads the repository's own configuration.
   */
  readonly projectDir?: string;
  /** Agent settings directory; defaults to a missing directory beside the turn's cwd. */
  readonly agentDir?: string;
  /**
   * Receives configuration problems the extension reports at load. The harness
   * collects them into `problems`; production writes them to stderr.
   */
  readonly reportProblem?: (message: string) => void;
  /**
   * Grace a stop gives the polite signal before forcing; defaults to the tests'
   * twenty milliseconds. The sequence is what a test proves, not the wait; pass
   * the supervisor's real default to assert it.
   */
  readonly killGraceMs?: number;
  /**
  /**
   * How long a forced kill gets to clear the tree; defaults to the tests' fifteen
   * seconds. A confirmation window is an upper bound a real force kill answers in,
   * so the tests keep it wide: a loaded machine already turned the supervisor's
   * five seconds into a false `tree-survived`.
   */
  readonly killConfirmMs?: number;
  /** How often a follow read looks at the output file; defaults to the tests' five milliseconds. */
  readonly followPollMs?: number;
  /** How long a stop that lost to a surviving tree waits before retrying. */
  readonly survivedRetryMs?: number;
  /**
   * How a spawned command is supervised; absent, a real child is spawned. A
   * test passes a fake so a start answers without a process, which is how the
   * running-task cap is proved without paying for a spawn (issue #59).
   */
  readonly supervise?: (options: StartProcessOptions) => RunningProcess;
  /**
   * The handover a reload goes through (ADR-0046). Defaults to a slot this harness
   * owns and a fingerprint of its own, so a reload parks a runtime nobody claims and
   * no two tests can see each other's; a test driving a real reload hands both
   * harnesses the same slot and fingerprint.
   */
  readonly handover?: TaskHandoverOptions;
  /**
   * Receives the terminal notification bytes. The production writer is silent
   * unless stdout is a TTY, and a test runner's stdout is a pipe.
   */
  readonly notificationWrite?: (text: string) => void;
  /** Answers `ctx.ui.editor`; omit to release without a message; return undefined to simulate Esc. */
  readonly editor?: () => Promise<string | undefined> | string | undefined;
  /** How long the fake `sendUserMessage` waits before `hasPendingMessages` answers true. */
  readonly pendingDelayMs?: number;
  /** Start with a message already queued, so a send must not mix into it. */
  readonly pendingMessages?: boolean;
  /** Keep the queued message from ever arriving, the way a swallowing input handler does. */
  readonly swallowUserMessages?: boolean;
  /** Called when `sendUserMessage` is invoked, before delivery. */
  readonly onUserMessage?: (message: SentUserMessage) => void;
  /** Called when the fake delivery makes `hasPendingMessages` true. */
  readonly onPending?: () => void;
}

export interface Harness {
  /**
   * The extension as wired. Most tests only need the tools above; a seam that no
   * tool reaches — a foreground run, which waits inside a tool call — is here.
   */
  readonly controller: ExtensionController;
  /** Names of every tool the extension registered. */
  readonly toolNames: readonly string[];
  /** The description the model reads for one registered tool. */
  toolDescription(toolName: string): string;
  /** The JSON Schema pi validates one tool's arguments against, as registered. */
  toolParameters(toolName: string): Record<string, unknown>;
  /**
   * The shared event bus the extension publishes on, handed over exactly as pi
   * does: a test subscribes here to see what another extension would see.
   */
  readonly events: EventBus;
  /** Configuration problems reported while the extension loaded, oldest first. */
  readonly problems: readonly string[];
  /** Every message sent with `sendMessage`, oldest first. */
  readonly messages: readonly SentMessage[];
  /** Every `pi.sendUserMessage` call, oldest first. */
  readonly userMessages: readonly SentUserMessage[];
  /** Titles of every `ctx.ui.editor` the extension opened, oldest first. */
  readonly editorTitles: readonly string[];
  /** Live `ctx.ui.onTerminalInput` handlers, oldest first. */
  readonly terminalInputHandlers: readonly TerminalInputHandler[];
  /** Custom types the extension registered a message renderer for. */
  readonly rendererTypes: readonly string[];
  /** Custom types the extension registered a session-entry renderer for. */
  readonly entryRendererTypes: readonly string[];
  /** Every `pi.appendEntry` call, oldest first: what the session persisted for a card. */
  readonly entries: readonly AppendedEntry[];
  /** Draw one session entry through the renderer registered for its type. */
  renderEntry(customType: string, data: unknown, width?: number): string;
  /**
   * Call a registered tool as the model would, from the given turn. `signal` is
   * the abort the harness hands pi on an Esc; only an abort-aware tool sees it.
   */
  call(
    toolName: string,
    params: Record<string, unknown>,
    turn?: Turn,
    signal?: AbortSignal,
  ): Promise<AgentToolResult<unknown>>;
  /** Draw a custom message through the renderer registered for its type. */
  render(customType: string, details: unknown, options?: Partial<MessageRenderOptions>): string;
  /** Draw one session entry through its registered `EntryRenderer`. */
  /** Names of every command the extension registered. */
  readonly commandNames: readonly string[];
  /** Keys of every shortcut the extension registered, in registration order. */
  readonly shortcutKeys: readonly string[];
  /** Run a registered shortcut the way a keypress would, and wait for it to return. */
  runShortcut(key: string, turn?: Turn): Promise<void>;
  /** Run a registered command the way the user would, and wait for it to return. */
  runCommand(name: string, args?: string, turn?: Turn): Promise<void>;
  /** The component the most recent `ctx.ui.custom` handed to pi, if any. */
  lastCustom(): Component | undefined;
  /** The options the most recent `ctx.ui.custom` was opened with. */
  lastCustomOptions(): CustomOptions | undefined;
  /** Every status-line update the extension made, oldest first. */
  readonly statuses: readonly StatusUpdate[];
  /** Every widget the extension set, oldest first; an empty list clears the slot. */
  readonly widgets: readonly WidgetUpdate[];
  /** Keys passed to `setWidget`, for a quick "did it use the widget slot" check. */
  readonly widgetKeys: readonly string[];
  /**
   * Every `ctx.ui.notify` the extension made, oldest first. A one-time notice is a
   * channel in its own right: a detach that only repainted the status line would be
   * invisible here, so the tests can tell the two apart.
   */
  readonly notifications: readonly NotificationUpdate[];
  /**
   * Pump loops due at a fake instant, as the extension timer would. While the
   * agent is idle this also delivers the wakes the pump recorded.
   */
  pump(at: number): Promise<LoopFire[]>;
  /** Hand queued wakes to pi if the agent is idle, as `agent_settled` does. */
  flushWakes(): Promise<void>;
  /** Wakes recorded but not yet handed to pi: non-zero while the agent is busy. */
  readonly pendingWakes: number;
  /**
   * Fire one extension event, as pi would, awaited in registration order. Events
   * such as `tool_execution_start` reach pi from outside a tool call, so this is
   * the only way a test can drive them.
   */
  emit(event: { readonly type: string } & Record<string, unknown>, turn?: Turn): Promise<void>;
  /**
   * Fire one event and return every handler's result, in registration order, as
   * pi's runner does.
   */
  emitWithResults(
    event: { readonly type: string } & Record<string, unknown>,
    turn?: Turn,
  ): Promise<unknown[]>;
  /** Run the extension's session_start handlers for a turn. */
  startSession(turn?: Turn): Promise<void>;
  /**
   * End the session as pi does on a reload: the shutdown handlers run, then the
   * instance is invalidated, so every later `pi.*` call — `sendMessage` above all
   * — throws the way it does in production.
   */
  shutdownSession(turn?: Turn): Promise<void>;
}

/** One call the extension made to `ctx.ui.setWidget`. */
/** The width a widget factory is rendered at when the harness records a component. */
export const HARNESS_WIDGET_WIDTH = 80;

/** One call the extension made to `ctx.ui.setWidget`. */
export interface WidgetUpdate {
  readonly key: string;
  readonly lines: readonly string[];
  /** The component a factory form returned; absent for a plain string array. */
  readonly component?: Component;
  /** Where the widget was placed, when the call asked. */
  readonly placement?: string;
}

/** One call the extension made to `ctx.ui.setStatus`. */
export interface StatusUpdate {
  readonly key: string;
  readonly text: string | undefined;
}

/** One call the extension made to `ctx.ui.notify`; the level it chose is kept. */
export interface NotificationUpdate {
  readonly message: string;
  readonly level: string | undefined;
}

/** The parts of the `ctx.ui.custom` options a panel cares about. */
export interface CustomOptions {
  readonly overlay?: boolean;
  readonly overlayOptions?: unknown;
}

let callCounter = 0;

/**
 * pi's refusal once a session is replaced or reloaded, in the words it uses; the
 * harness throws the same one from every `pi.*` call a stale instance still makes.
 */
const STALE_REFUSAL = "This extension ctx is stale after session replacement or reload.";

/** What pi accepts for a command: everything but the name and source info it fills in. */
type CommandDefinition = Parameters<ExtensionAPI["registerCommand"]>[1];

/** What pi accepts for a shortcut: the key is stored beside it in the harness map. */
type ShortcutDefinition = Parameters<ExtensionAPI["registerShortcut"]>[1];

function createToolContext(turn: Turn, ui?: unknown): ExtensionToolContext {
  // Event handlers in pi receive the same UI surface as a command, which is how
  // the extension can publish its status line before anyone opens the panel.
  const context = {
    cwd: turn.cwd,
    // pi's own shell tools read the session file to expose `PI_SESSION_FILE`;
    // this harness has none, and an absent one is what pi leaves out.
    sessionManager: { getSessionId: () => turn.sessionId, getSessionFile: () => undefined },
    ...(ui === undefined ? {} : { ui, hasUI: true }),
  };
  return context as unknown as ExtensionToolContext;
}

function messageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return (content as ReadonlyArray<{ text?: string }>).map((item) => item.text ?? "").join("\n");
}

/**
 * A stand-in `Theme` that wraps styled text in `<token>…</token>` markers, so a
 * test can see which theme token a renderer used without depending on ANSI.
 */
export function fakeTheme(): Theme {
  const style = (token: string, text: string): string => `<${token}>${text}</${token}>`;
  return {
    fg: style,
    bg: style,
    bold: (text: string) => style("bold", text),
    italic: (text: string) => style("italic", text),
    underline: (text: string) => style("underline", text),
    inverse: (text: string) => style("inverse", text),
    strikethrough: (text: string) => style("strikethrough", text),
  } as unknown as Theme;
}

/**
 * A stand-in `Theme` that draws text exactly as given. The panel measures every line
 * it draws, so a theme whose styling is not ANSI would be measured as wider than the
 * terminal and the panel would cut real content to fit a test's markers.
 */
export function plainTheme(): Theme {
  const plain = (_colour: string, text: string): string => text;
  const decorate = (text: string): string => text;
  return {
    fg: plain,
    bg: plain,
    bold: decorate,
    italic: decorate,
    underline: decorate,
    inverse: decorate,
    strikethrough: decorate,
  } as unknown as Theme;
}

/**
 * Load the extension against a fake API and return a caller for its tools.
 *
 * The environment is explicit so a test can set a limit without touching the
 * process's own environment, and so an invalid value can be handed to the loader.
 * The clock and the pump are explicit too, so no real timer drives a loop.
 */
export function createHarness(defaultTurn: Turn, options: HarnessOptions = {}): Harness {
  const problems: string[] = [];
  const tools: ToolDefinition[] = [];
  const renderers = new Map<string, MessageRenderer>();
  const entryRenderers = new Map<string, EntryRenderer>();
  const entries: AppendedEntry[] = [];
  const messages: SentMessage[] = [];
  const userMessages: SentUserMessage[] = [];
  const editorTitles: string[] = [];
  const terminalInputHandlers: TerminalInputHandler[] = [];
  let pending = options.pendingMessages ?? false;
  const handlers = new Map<string, Array<(event: unknown, ctx: unknown) => unknown>>();
  const commands = new Map<string, CommandDefinition>();
  const shortcuts = new Map<string, ShortcutDefinition>();
  const statuses: StatusUpdate[] = [];
  const widgetKeys: string[] = [];
  const widgets: WidgetUpdate[] = [];
  const notifications: NotificationUpdate[] = [];
  let opened: { component: Component; options: CustomOptions } | undefined;

  /**
   * pi invalidates a whole extension instance once its session is replaced or
   * reloaded: from then on, a call the old instance makes to `pi` throws. A task
   * outlives the instance that started it, so a seam still running after shutdown
   * meets that refusal here instead of a quiet no-op.
   */
  let stale = false;

  // pi's own bus, so a listener that throws is isolated the way it is in
  // production and the tests observe the real emit/on contract.
  const events = createEventBus();

  /**
   * The bus as pi hands it to an extension: the object a test subscribes to, seen
   * through the same stale refusal every other `pi.*` call meets after a reload.
   * Without this the harness would let an invalidated instance publish in silence,
   * which is not what production does.
   */
  const apiEvents: EventBus = {
    emit(channel, data) {
      if (stale) throw new Error(STALE_REFUSAL);
      events.emit(channel, data);
    },
    on(channel, handler) {
      if (stale) throw new Error(STALE_REFUSAL);
      return events.on(channel, handler);
    },
  };

  const fakeTui = { requestRender: () => undefined } as unknown as TUI;
  const ui = {
    custom<T>(
      factory: (
        tui: TUI,
        theme: Theme,
        keybindings: KeybindingsManager,
        done: (result: T) => void,
      ) => Component | Promise<Component>,
      options?: CustomOptions,
    ): Promise<T> {
      return new Promise<T>((resolve, reject) => {
        const open = (component: Component): void => {
          opened = { component, options: options ?? {} };
        };
        try {
          const produced = factory(fakeTui, plainTheme(), {} as KeybindingsManager, resolve);
          if (produced instanceof Promise) produced.then(open, reject);
          else open(produced);
        } catch (error) {
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      });
    },
    setStatus(key: string, text: string | undefined): void {
      statuses.push({ key, text });
    },
    setWidget(
      key: string,
      content: readonly string[] | ((tui: TUI, theme: Theme) => Component) | undefined,
      options?: { readonly placement?: string },
    ): void {
      widgetKeys.push(key);
      if (typeof content === "function") {
        const component = content(fakeTui, plainTheme());
        widgets.push({
          key,
          lines: [...component.render(HARNESS_WIDGET_WIDTH)],
          component,
          ...(options?.placement === undefined ? {} : { placement: options.placement }),
        });
        return;
      }
      widgets.push({ key, lines: content === undefined ? [] : [...content] });
    },
    notify(message: string, level?: string): void {
      notifications.push({ message, level });
    },
    onTerminalInput(handler: TerminalInputHandler): () => void {
      terminalInputHandlers.push(handler);
      return () => {
        const index = terminalInputHandlers.indexOf(handler);
        if (index >= 0) terminalInputHandlers.splice(index, 1);
      };
    },
    async editor(title: string): Promise<string | undefined> {
      editorTitles.push(title);
      return options.editor === undefined ? "" : options.editor();
    },
  };

  const commandContext = (turn: Turn): ExtensionCommandContext =>
    ({
      cwd: turn.cwd,
      mode: "tui",
      hasUI: true,
      sessionManager: { getSessionId: () => turn.sessionId },
      isIdle: () => turn.isIdle ?? true,
      hasPendingMessages: () => pending,
      ui,
    }) as unknown as ExtensionCommandContext;

  const api = {
    // The stale-aware wrapper; `harness.events` stays the raw bus a test listens on.
    events: apiEvents,
    registerCommand(name: string, definition: CommandDefinition): void {
      commands.set(name, definition);
    },
    registerShortcut(key: string, definition: ShortcutDefinition): void {
      shortcuts.set(key, definition);
    },
    registerTool(tool: ToolDefinition): void {
      tools.push(tool);
    },
    registerMessageRenderer(customType: string, renderer: MessageRenderer): void {
      renderers.set(customType, renderer);
    },
    // A session entry, not a message: what the user's card is persisted as.
    registerEntryRenderer(customType: string, renderer: EntryRenderer): void {
      entryRenderers.set(customType, renderer);
    },
    appendEntry(customType: string, data?: unknown): void {
      entries.push({ customType, data });
    },
    // pi's settings, as far as the extension reads them: the retry budget only,
    // because that is the one setting a test varies (ticket #47).
    getSettings(): { readonly retry?: { readonly enabled: boolean; readonly maxRetries: number } } {
      return options.maxRetries === undefined
        ? {}
        : { retry: { enabled: true, maxRetries: options.maxRetries } };
    },
    on(event: string, handler: (event: unknown, ctx: unknown) => unknown): () => void {
      const list = handlers.get(event) ?? [];
      list.push(handler);
      handlers.set(event, list);
      return () => undefined;
    },
    sendMessage(
      message: {
        customType: string;
        content: unknown;
        display: boolean;
        details?: unknown;
      },
      options?: SentMessage["options"],
    ): void {
      if (stale) {
        throw new Error(STALE_REFUSAL);
      }
      messages.push({
        customType: message.customType,
        content: messageText(message.content),
        display: message.display,
        details: message.details,
        options: options ?? {},
      });
    },
    sendUserMessage(content: string, messageOptions?: SentUserMessage["options"]): void {
      if (stale) throw new Error(STALE_REFUSAL);
      const message = { content, options: messageOptions ?? {} };
      userMessages.push(message);
      options.onUserMessage?.(message);
      if (options.swallowUserMessages === true) return;
      const deliver = (): void => {
        pending = true;
        options.onPending?.();
      };
      const delay = options.pendingDelayMs ?? 5;
      if (delay <= 0) deliver();
      else setTimeout(deliver, delay);
    },
  };

  /**
   * Run one event's handlers, awaited in registration order. A shutdown ends the
   * instance the way pi ends it: the event goes out, then every later `pi.*` call
   * from it throws — the refusal a notice that outlived its session meets.
   */
  const emitEvent = async (
    event: { readonly type: string } & Record<string, unknown>,
    turn: Turn,
  ): Promise<unknown[]> => {
    const results: unknown[] = [];
    for (const handler of handlers.get(event.type) ?? []) {
      const result = await handler(event, createToolContext(turn, ui));
      results.push(result);
      applyFrozenPrompt(event, result);
    }
    if (event.type === "session_shutdown") stale = true;
    return results;
  };

  const controller = createExtension(api as unknown as ExtensionAPI, {
    now: options.now,
    env: options.env ?? inheritedEnv(),
    pumpIntervalMs: 0,
    ...(options.iterationCallLimit === undefined
      ? {}
      : { iterationCallLimit: options.iterationCallLimit }),
    ...(options.iterationHistoryLimit === undefined
      ? {}
      : { iterationHistoryLimit: options.iterationHistoryLimit }),
    projectDir: options.projectDir ?? defaultTurn.cwd,
    agentDir: options.agentDir ?? join(defaultTurn.cwd, "agent-settings"),
    reportProblem: (message) => {
      problems.push(message);
      options.reportProblem?.(message);
    },
    writeTerminal: options.notificationWrite,
    handover: options.handover ?? { fingerprint: "harness", slot: new Map() },
    // A stop and a follow are real here — real taskkill, real output file — and
    // only the waits between their steps are shortened: a suite that spent the
    // production three seconds per kill was measuring its own patience (#32). The
    // confirmation window goes the other way: the production five seconds reported
    // a tree that was still leaving as a survivor.
    killGraceMs: options.killGraceMs ?? TEST_KILL_GRACE_MS,
    killConfirmMs: options.killConfirmMs ?? TEST_KILL_CONFIRM_MS,
    followPollMs: options.followPollMs ?? TEST_FOLLOW_POLL_MS,
    ...(options.survivedRetryMs === undefined ? {} : { survivedRetryMs: options.survivedRetryMs }),
    ...(options.supervise === undefined ? {} : { supervise: options.supervise }),
  });

  return {
    controller,
    events,
    toolNames: tools.map((tool) => tool.name),
    toolDescription(toolName: string): string {
      const tool = tools.find((candidate) => candidate.name === toolName);
      if (tool === undefined) throw new Error(`tool ${toolName} is not registered`);
      return tool.description;
    },
    toolParameters(toolName: string): Record<string, unknown> {
      const tool = tools.find((candidate) => candidate.name === toolName);
      if (tool === undefined) throw new Error(`tool ${toolName} is not registered`);
      return tool.parameters as Record<string, unknown>;
    },
    problems,
    messages,
    userMessages,
    editorTitles,
    terminalInputHandlers,
    rendererTypes: [...renderers.keys()],
    entries,
    entryRendererTypes: [...entryRenderers.keys()],
    renderEntry(customType, data, width = 80) {
      const renderer = entryRenderers.get(customType);
      if (renderer === undefined) {
        throw new Error(
          `no entry renderer for ${customType}; registered: ${[...entryRenderers.keys()]}`,
        );
      }
      const component = renderer(
        {
          type: "custom",
          customType,
          data,
          id: "entry-1",
          timestamp: new Date().toISOString(),
          parentId: null,
        },
        { expanded: false, keyText: () => "", keyHint: () => "" },
        fakeTheme(),
      );
      return component === undefined ? "" : component.render(width).join("\n");
    },
    async call(toolName, params, turn = defaultTurn, signal = undefined) {
      const tool = tools.find((candidate) => candidate.name === toolName);
      if (tool === undefined) {
        throw new Error(
          `tool ${toolName} is not registered; registered: ${tools.map((t) => t.name)}`,
        );
      }
      callCounter += 1;
      return tool.execute(
        `call-${String(callCounter)}`,
        params as never,
        signal,
        undefined,
        createToolContext(turn),
      );
    },
    render(customType, details, options) {
      const renderer = renderers.get(customType);
      if (renderer === undefined) {
        throw new Error(
          `no message renderer for ${customType}; registered: ${[...renderers.keys()]}`,
        );
      }
      const component = renderer(
        { role: "custom", customType, content: "", display: true, details, timestamp: Date.now() },
        { expanded: false, outputPad: 0, keyText: () => "", keyHint: () => "", ...options },
        fakeTheme(),
      );
      return component === undefined ? "" : component.render(80).join("\n");
    },
    commandNames: [...commands.keys()],
    shortcutKeys: [...shortcuts.keys()],
    async runShortcut(key, turn = defaultTurn) {
      const shortcut = shortcuts.get(key);
      if (shortcut === undefined) {
        throw new Error(
          `shortcut ${key} is not registered; registered: ${[...shortcuts.keys()].join(", ")}`,
        );
      }
      await shortcut.handler(commandContext(turn));
    },
    async runCommand(name, args = "", turn = defaultTurn) {
      const command = commands.get(name);
      if (command === undefined) {
        throw new Error(
          `command ${name} is not registered; registered: ${[...commands.keys()].join(", ")}`,
        );
      }
      await command.handler(args, commandContext(turn));
    },
    lastCustom: () => opened?.component,
    lastCustomOptions: () => opened?.options,
    statuses,
    widgets,
    widgetKeys,
    notifications,
    pump(at) {
      return controller.pump(at);
    },
    flushWakes() {
      return controller.flushWakes();
    },
    get pendingWakes() {
      return controller.wakes.size;
    },
    async emit(event, turn = defaultTurn) {
      await emitEvent(event, turn);
    },
    async emitWithResults(event, turn = defaultTurn) {
      return emitEvent(event, turn);
    },
    async shutdownSession(turn = defaultTurn) {
      await emitEvent({ type: "session_shutdown", reason: "reload" }, turn);
    },
    async startSession(turn = defaultTurn) {
      for (const handler of handlers.get("session_start") ?? []) {
        await handler({ type: "session_start", reason: "startup" }, createToolContext(turn, ui));
      }
    },
  };
}

/** Mirror pi's runner: a handler result carrying `systemPrompt` freezes later handlers' prompt. */
function applyFrozenPrompt(event: unknown, result: unknown): void {
  if (typeof result !== "object" || result === null || !("systemPrompt" in result)) return;
  const { systemPrompt } = result as { systemPrompt?: unknown };
  if (typeof systemPrompt !== "string") return;
  if (typeof event !== "object" || event === null) return;
  const options = (event as { systemPromptOptions?: { forceSystemPrompt?: string } })
    .systemPromptOptions;
  if (options !== undefined) options.forceSystemPrompt = systemPrompt;
}

/** Text of a tool result, flattened for assertions. */
export function resultText(result: AgentToolResult<unknown>): string {
  return result.content.map((item) => (item.type === "text" ? item.text : "")).join("\n");
}
