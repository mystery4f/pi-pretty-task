import { describe, expect, it, vi } from "vitest";
import { openEditorWithClipboardPaste, pasteToEditorInput } from "../../src/ui/editor-paste.js";

function deps(text: string | undefined, matches = true) {
  return {
    matchesPasteKey: vi.fn(() => matches),
    readClipboard: vi.fn(() => text),
  };
}

describe("pasteToEditorInput", () => {
  it("rewrites the paste key into a bracketed paste carrying the clipboard text", () => {
    const d = deps("hello\nworld");

    expect(pasteToEditorInput("\u0016", d)).toEqual({
      data: "\u001b[200~hello\nworld\u001b[201~",
    });
    expect(d.readClipboard).toHaveBeenCalledOnce();
  });

  it("leaves every other key alone without reading the clipboard", () => {
    const d = deps("hello", false);

    expect(pasteToEditorInput("a", d)).toBeUndefined();
    expect(d.readClipboard).not.toHaveBeenCalled();
  });

  it("swallows the paste key when the clipboard is empty or unreadable", () => {
    for (const text of [undefined, ""]) {
      const d = deps(text);

      expect(pasteToEditorInput("\u0016", d)).toEqual({ consume: true });
    }
  });

  it("ignores key release and repeat events", () => {
    for (const data of ["\u001b[118;5:3u", "\u001b[118;5:2u"]) {
      const d = deps("hello");

      expect(pasteToEditorInput(data, d)).toBeUndefined();
      expect(d.readClipboard).not.toHaveBeenCalled();
    }
  });
});

describe("openEditorWithClipboardPaste", () => {
  it("keeps the input listener only while the editor is open", async () => {
    let finish: (text: string | undefined) => void = () => undefined;
    const editor = vi.fn(() => new Promise<string | undefined>((resolve) => (finish = resolve)));
    const unsubscribe = vi.fn();
    let handler: ((data: string) => unknown) | undefined;
    const ui = {
      onTerminalInput: vi.fn((next: (data: string) => unknown) => {
        handler = next;
        return unsubscribe;
      }),
      editor,
    };

    const opening = openEditorWithClipboardPaste(ui, "title");
    expect(handler).toBeTypeOf("function");
    finish("message");

    await expect(opening).resolves.toBe("message");
    expect(editor).toHaveBeenCalledWith("title");
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it("unsubscribes when the editor rejects", async () => {
    const unsubscribe = vi.fn();
    const failure = new Error("editor failed");
    const ui = {
      onTerminalInput: vi.fn(() => unsubscribe),
      editor: vi.fn(async () => {
        throw failure;
      }),
    };

    await expect(openEditorWithClipboardPaste(ui, "title")).rejects.toThrow("editor failed");
    expect(unsubscribe).toHaveBeenCalledOnce();
  });
});
