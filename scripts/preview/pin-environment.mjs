/**
 * Pin what a committed preview must not depend on: the clock's zone and the platform.
 *
 * The panels print a clock and list the settings keys of the current platform, so a dump
 * written in +08:00 read back as 09:11:58 on a UTC runner, and the settings page showed
 * `posixShell` on Linux where the committed text said `shell`. Both are facts about the
 * machine, not about the panel, so every preview entry point imports this first and the
 * images and the dump agree wherever they are rendered.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

process.env.TZ = "UTC";

// `process.platform` is a plain data property; the panel reads it at render time, so the
// override has to land before the first frame is drawn. Previews always show the Windows
// key list, which is the one the committed images carry.
Object.defineProperty(process, "platform", { value: "win32", configurable: true });
