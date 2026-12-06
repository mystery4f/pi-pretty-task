/**
 * One key this extension binds, read once from configuration and rendered the way
 * pi renders a key.
 *
 * A setting that names a key is only worth having if a value that cannot be a key
 * fails at load: `matchesKey` answers false for anything it cannot parse and
 * `registerShortcut` stores the string it was handed, so a typo that reached
 * registration would install a shortcut nothing can press (ADR-0037).
 *
 * The modifiers are pi's own four. The aliases below are the only spellings this
 * extension adds, and each one exists because a keyboard legend uses it: `cmd` and
 * `command` are the macOS key pi calls `super`, `win` the Windows key of the same
 * name, and `option` the macOS legend of `alt` (ADR-0037).
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { Key, type KeyId } from "@earendil-works/pi-tui";

/** Every modifier spelling accepted, mapped to the name pi writes. */
const MODIFIER_ALIASES: Readonly<Record<string, string>> = {
  ctrl: "ctrl",
  shift: "shift",
  alt: "alt",
  super: "super",
  option: "alt",
  cmd: "super",
  command: "super",
  win: "super",
};

/**
 * The order modifiers are written in, so one key has one spelling however it was
 * typed. `ctrl` first keeps `ctrl+shift+b` reading the way every document writes it.
 */
const MODIFIER_ORDER = ["ctrl", "shift", "alt", "super"] as const;

/** Base keys pi accepts besides a letter or digit: the names it already answers to. */
const NAMED_BASE_KEYS: readonly string[] = Object.values(Key).flatMap((value) =>
  typeof value === "string" ? [value] : [],
);

/** How a base key is written for a person; a name this does not list is capitalised. */
const BASE_KEY_LABELS: Readonly<Record<string, string>> = {
  down: "↓",
  up: "↑",
  left: "←",
  right: "→",
  escape: "Esc",
  pageUp: "PgUp",
  pageDown: "PgDn",
};

/** The names an error message lists, short enough to read in a terminal one line at a time. */
const NAMED_BASE_KEY_HINT =
  "a letter or digit, or a name pi knows: escape, tab, enter, space, backspace, delete, insert, home, end, pageUp, pageDown, up, down, left, right, f1–f12, and the symbol names";

/** A key this extension binds: the spelling pi takes, and the spelling a person reads. */
export interface ShortcutKey {
  /** Canonical KeyId handed to `registerShortcut`: normalized aliases, one modifier order. */
  readonly keyId: KeyId;
  /** The same key for a person on this platform: `Shift↓`, `Ctrl+Shift+B`, `Shift+Option+B`. */
  readonly label: string;
}

/** Both keys one load answers to. */
export interface Shortcuts {
  /** Opens the panel (the door the status line advertises). */
  readonly tasks: ShortcutKey;
  /** Lets exactly one waiting command go: a foreground command or a blocked call. */
  readonly release: ShortcutKey;
}

/**
 * The defaults, per platform (ADR-0037).
 *
 * All three answer the same value today, and the table stays because the decision is
 * per platform: a terminal on one OS may deliver a key the others do not. The reason
 * each default is what it is lives in the ADR, not in a second copy here.
 */
export function defaultShortcutKeyIds(platform: NodeJS.Platform): {
  readonly tasks: KeyId;
  readonly release: KeyId;
} {
  // macOS and Windows are written out rather than falling through to a shared
  // default, so a later platform decision has a line to land on.
  if (platform === "darwin" || platform === "win32" || platform === "linux") {
    return { tasks: "shift+down", release: "ctrl+shift+b" };
  }
  return { tasks: "shift+down", release: "ctrl+shift+b" };
}

/** The platform's own pair, parsed and written for a person: what that platform binds. */
export function defaultShortcuts(platform: NodeJS.Platform): Shortcuts {
  const ids = defaultShortcutKeyIds(platform);
  return {
    tasks: { keyId: ids.tasks, label: shortcutLabel(ids.tasks, platform) },
    release: { keyId: ids.release, label: shortcutLabel(ids.release, platform) },
  };
}

/**
 * The canonical KeyId for `raw`, or a throw that names what was received and what is
 * accepted. `subject` is the setting's own path (`settings.tasksShortcut`), so the
 * caller can prefix the file and the message still reads as one sentence.
 *
 * Nothing is guessed: an alias resolves because a table lists it, a duplicate
 * modifier is refused because the terminal would report the key once, and a base key
 * pi cannot parse is refused because `matchesKey` would silently answer false for it.
 */
export function parseShortcutKey(raw: unknown, subject: string): KeyId {
  if (typeof raw !== "string") {
    throw new Error(
      `${subject} must be a key in pi's KeyId syntax, such as \`ctrl+shift+b\`; received ${JSON.stringify(raw)}`,
    );
  }
  const text = raw.trim();
  const parts = text.split("+");
  const base = parts.pop() ?? "";
  if (parts.length > 4 || base.length === 0 || parts.some((part) => part.length === 0)) {
    throw new Error(
      `${subject} is not a key in pi's KeyId syntax; received ${JSON.stringify(raw)}`,
    );
  }

  const modifiers = new Set<string>();
  for (const part of parts) {
    const name = MODIFIER_ALIASES[part.toLowerCase()];
    if (name === undefined) {
      throw new Error(
        `${subject} does not accept the modifier ${JSON.stringify(part)}; a modifier is one of ctrl, shift, alt, super, optionally spelled option (alt), cmd or command or win (super); received ${JSON.stringify(raw)}`,
      );
    }
    if (modifiers.has(name)) {
      throw new Error(
        `${subject} names ${name} twice; a key carries each modifier once; received ${JSON.stringify(raw)}`,
      );
    }
    modifiers.add(name);
  }

  const key = base.toLowerCase() === "esc" ? "escape" : base;
  const acceptedBase =
    /^[a-z0-9]$/u.test(base) || NAMED_BASE_KEYS.includes(key) || NAMED_BASE_KEYS.includes(base);
  if (!acceptedBase) {
    throw new Error(
      `${subject} does not accept the key ${JSON.stringify(base)}; a key is ${NAMED_BASE_KEY_HINT}; received ${JSON.stringify(raw)}`,
    );
  }

  // The checks above are pi's own grammar, so the join is a KeyId by construction;
  // TypeScript cannot see a template literal assembled at runtime, hence the one cast.
  const ordered = MODIFIER_ORDER.filter((name) => modifiers.has(name));
  return [...ordered, key].join("+") as KeyId;
}

/** The same key as `parseShortcutKey` reads it, plus how this platform writes it. */
export function shortcutKey(raw: unknown, platform: NodeJS.Platform, subject: string): ShortcutKey {
  const keyId = parseShortcutKey(raw, subject);
  return { keyId, label: shortcutLabel(keyId, platform) };
}

/**
 * A KeyId written for a person: each part capitalised, `alt` called `option` on
 * macOS as pi's own `formatKeyPart` does, and arrows drawn as arrows.
 */
export function shortcutLabel(keyId: string, platform: NodeJS.Platform): string {
  const parts = keyId.split("+");
  const base = parts.pop() ?? keyId;
  const modifiers = parts.map((part) => {
    const name = platform === "darwin" && part === "alt" ? "option" : part;
    return `${name.charAt(0).toUpperCase()}${name.slice(1)}`;
  });
  return [...modifiers, formatBaseKey(base)].join("+");
}

function formatBaseKey(base: string): string {
  const labelled = BASE_KEY_LABELS[base];
  if (labelled !== undefined) return labelled;
  if (/^[a-z0-9]$/u.test(base)) return base.toUpperCase();
  return `${base.charAt(0).toUpperCase()}${base.slice(1)}`;
}
