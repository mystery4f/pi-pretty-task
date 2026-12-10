/**
 * The identity of the code a load ran: one hash over every file under the
 * extension's source directory, taken while the load is being built.
 *
 * pi evaluates the module again on every `/reload`, so two loads of one process
 * can run two versions of this code. A runtime is handed over only to the code
 * that built it (ADR-0046), and this is what "the same code" means. It has to be
 * taken at load time: read later, it would describe the files as edited, not the
 * code as loaded. Hashing a few dozen small files costs a few milliseconds, once
 * per load.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Hash every file under `directory`, each by its relative path and its bytes.
 * Where the directory sits is not part of it, and neither is the order the
 * filesystem lists its entries in.
 */
export function sourceFingerprint(directory: string): string {
  const hash = createHash("sha256");
  for (const file of sourceFiles(directory, "")) {
    hash.update(file);
    hash.update("\0");
    hash.update(readFileSync(join(directory, file)));
    hash.update("\0");
  }
  return hash.digest("hex");
}

/** Every file under `directory` as a path relative to it, in plain string order. */
function sourceFiles(directory: string, prefix: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      files.push(...sourceFiles(join(directory, entry.name), `${prefix}${entry.name}/`));
    } else {
      files.push(`${prefix}${entry.name}`);
    }
  }
  return files.sort();
}
