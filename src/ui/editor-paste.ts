/**
 * Clipboard text paste for the release message dialog (ADR-0052).
 *
 * `ctx.ui.editor` opens pi's ExtensionEditorComponent, which forwards every key
 * except cancel and external-editor to a plain Editor. That Editor inserts text
 * only from a bracketed-paste sequence, and the extension API does not expose the
 * main editor's `app.clipboard.pasteImage` handling, so Ctrl+V inside the dialog
 * does nothing. While the dialog is open, this module listens to raw terminal
 * input and rewrites the paste key into the bracketed paste the dialog's Editor
 * already knows how to insert.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { spawnSync } from "node:child_process";

import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import {
  getKeybindings,
  isKeyRelease,
  isKeyRepeat,
  type KeyId,
  matchesKey,
} from "@earendil-works/pi-tui";

/** The host keybinding whose default is ctrl+v (alt+v and ctrl+v on Windows). */
const PASTE_KEYBINDING = "app.clipboard.pasteImage";

/** Bracketed paste markers: the only paste shape the dialog's Editor understands. */
const PASTE_START = "\u001b[200~";
const PASTE_END = "\u001b[201~";

/** The same ceiling pi's clipboard reader uses; a release message never needs more. */
const MAX_CLIPBOARD_BYTES = 50 * 1024 * 1024;

/** One platform command that prints the clipboard text on stdout. */
interface ClipboardCommand {
  readonly file: string;
  readonly args: readonly string[];
  readonly timeoutMs: number;
}

/** What the input listener needs; injected so the rewrite is testable without a clipboard. */
export interface PasteInputDeps {
  readonly matchesPasteKey: (data: string) => boolean;
  readonly readClipboard: () => string | undefined;
}

/** One terminal input listener's answer: consume the key, or replace its data. */
export interface TerminalInputRewrite {
  readonly consume?: boolean;
  readonly data?: string;
}

/**
 * Turn the paste key into the bracketed paste the dialog's Editor inserts, or
 * leave every other key alone. The key is swallowed when the clipboard has no
 * text: a naked Ctrl+V means nothing to the Editor anyway, and letting it through
 * would only make the failure depend on the focused component.
 */
export function pasteToEditorInput(
  data: string,
  deps: PasteInputDeps,
): TerminalInputRewrite | undefined {
  if (isKeyRelease(data) || isKeyRepeat(data)) return undefined;
  if (!deps.matchesPasteKey(data)) return undefined;
  const text = deps.readClipboard();
  if (text === undefined || text.length === 0) return { consume: true };
  return { data: `${PASTE_START}${text}${PASTE_END}` };
}

/**
 * Open the editor with clipboard paste enabled for its lifetime. The listener is
 * registered before the dialog opens and always removed afterwards, including
 * when the user cancels or the editor rejects.
 */
export async function openEditorWithClipboardPaste(
  ui: Pick<ExtensionUIContext, "editor" | "onTerminalInput">,
  title: string,
): Promise<string | undefined> {
  const unsubscribe = ui.onTerminalInput((data) =>
    pasteToEditorInput(data, {
      matchesPasteKey: matchesPasteKeybinding,
      readClipboard: readClipboardTextSync,
    }),
  );
  try {
    return await ui.editor(title);
  } finally {
    unsubscribe();
  }
}

/** `getKeybindings()` returns the host's manager at runtime, which also knows `app.*` ids. */
function matchesPasteKeybinding(data: string): boolean {
  const keybindings = getKeybindings() as unknown as {
    getKeys(keybinding: string): readonly KeyId[];
  };
  const keys = keybindings.getKeys(PASTE_KEYBINDING);
  // A host too old to define the binding still pastes on the legacy default.
  if (keys.length === 0) return matchesKey(data, "ctrl+v");
  return keys.some((key) => matchesKey(data, key));
}

/**
 * Read the clipboard through the platform's own tool. pi's reader is async, but a
 * terminal input listener must answer synchronously, so the same command list is
 * run with `spawnSync`. A missing tool, a timeout or a non-zero exit all mean
 * "no text"; the next candidate is tried before giving up.
 */
export function readClipboardTextSync(env: NodeJS.ProcessEnv = process.env): string | undefined {
  for (const command of clipboardCommands(env)) {
    const result = spawnSync(command.file, command.args, {
      encoding: "utf8",
      timeout: command.timeoutMs,
      maxBuffer: MAX_CLIPBOARD_BYTES,
      windowsHide: true,
    });
    if (result.error === undefined && result.status === 0 && typeof result.stdout === "string") {
      return result.stdout.length > 0 ? result.stdout : undefined;
    }
  }
  return undefined;
}

/** The platform commands pi's own `readClipboardText` uses, in its order. */
function clipboardCommands(env: NodeJS.ProcessEnv): ClipboardCommand[] {
  if (env.TERMUX_VERSION) {
    return [{ file: "termux-clipboard-get", args: [], timeoutMs: 1000 }];
  }
  if (process.platform === "darwin") {
    return [{ file: "pbpaste", args: [], timeoutMs: 1000 }];
  }
  if (process.platform === "win32") {
    return [powershellGetClipboard(5000)];
  }
  const commands: ClipboardCommand[] = [];
  if (env.WAYLAND_DISPLAY) {
    commands.push({ file: "wl-paste", args: ["--no-newline", "--type", "text"], timeoutMs: 1000 });
  }
  if (env.DISPLAY) {
    commands.push({ file: "xclip", args: ["-selection", "clipboard", "-out"], timeoutMs: 1000 });
    commands.push({ file: "xsel", args: ["--clipboard", "--output"], timeoutMs: 1000 });
  }
  // WSL without a working Wayland/X clipboard still reaches the Windows one.
  if (env.WSL_DISTRO_NAME !== undefined || env.WSL_INTEROP !== undefined) {
    commands.push(powershellGetClipboard(5000));
  }
  return commands;
}

/** Windows PowerShell 5.1, forced to UTF-8 so non-ASCII text survives the pipe. */
function powershellGetClipboard(timeoutMs: number): ClipboardCommand {
  return {
    file: "powershell.exe",
    args: [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); [Console]::Out.Write((Get-Clipboard -Raw))",
    ],
    timeoutMs,
  };
}
