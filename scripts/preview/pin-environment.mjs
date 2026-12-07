/**
 * Pin what a committed preview must not depend on: the clock's zone.
 *
 * The panels print a clock, so a dump written in +08:00 read back as 09:11:58 on a UTC
 * runner and the gate failed on geography. Every preview entry point imports this first,
 * so the images and the dump agree wherever they are rendered.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

process.env.TZ = "UTC";

// The platform the settings page shows is not overridden here: pretending to be Windows
// makes the settings reader look for bash.exe. `render.mjs` passes `platform: "win32"`
// into the snapshot instead, which is all the page needs.
