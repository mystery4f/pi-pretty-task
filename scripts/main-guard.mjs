/**
 * Whether this module is the program, not merely something imported.
 *
 * A script whose top level is the work runs it on `import` too, and one accidental
 * `import("./scripts/preview/preview.mjs")` rewrote twelve committed images. Every
 * script that writes files or starts a browser asks this first.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { pathToFileURL } from "node:url";

export function isMain(importMetaUrl) {
  return process.argv[1] !== undefined && importMetaUrl === pathToFileURL(process.argv[1]).href;
}
