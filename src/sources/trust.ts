/**
 * The user-level trust list for project wake sources (ADR-0056). A project
 * source is only executed when the trust list names its absolute path together
 * with the sha256 of the file's current contents; editing the file invalidates
 * the old trust until the user confirms the new hash.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { createHash } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

import { writeAtomic } from "../tasks/base/atomic.js";

/** Version of the trust document this code writes. */
export const SOURCE_TRUST_VERSION = 1;

/** File name under `<agentDir>/pretty-task/`. */
export const SOURCE_TRUST_FILE = "source-trust.json";

/** One trusted project source: canonical path plus the content hash it had. */
export interface TrustedSourceEntry {
  readonly path: string;
  readonly hash: string;
}

/** The answer when checking one file against the trust list. */
export type SourceTrustVerdict = "trusted" | "changed" | "untrusted";

/** Where the user-level trust list lives. */
export function sourceTrustPath(agentDir: string): string {
  return join(agentDir, "pretty-task", SOURCE_TRUST_FILE);
}

/** Canonical spelling a trust entry records for a source path. */
export function trustPathFor(filePath: string): string {
  return resolve(filePath);
}

/** sha256 hex of the source file's bytes. */
export function sourceContentHash(content: string | Uint8Array): string {
  return createHash("sha256").update(content).digest("hex");
}

function decodeTrust(text: string): Map<string, string> {
  const entries = new Map<string, string>();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    return entries;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return entries;
  const list = (parsed as { entries?: unknown }).entries;
  if (!Array.isArray(list)) return entries;
  for (const item of list) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) continue;
    const path = (item as { path?: unknown }).path;
    const hash = (item as { hash?: unknown }).hash;
    if (
      typeof path === "string" &&
      typeof hash === "string" &&
      path.length > 0 &&
      hash.length > 0
    ) {
      entries.set(trustPathFor(path), hash);
    }
  }
  return entries;
}

/** Read the trust list as `path -> hash`; a missing or corrupt file means nothing is trusted. */
export async function readSourceTrust(trustFile: string): Promise<Map<string, string>> {
  let text: string;
  try {
    text = await readFile(trustFile, "utf8");
  } catch {
    return new Map();
  }
  return decodeTrust(text);
}

/** Replace the trust list atomically. */
export async function writeSourceTrust(
  trustFile: string,
  entries: ReadonlyMap<string, string>,
): Promise<void> {
  const list: TrustedSourceEntry[] = [...entries.entries()]
    .map(([path, hash]) => ({ path, hash }))
    .sort((left, right) => left.path.localeCompare(right.path));
  const document = { version: SOURCE_TRUST_VERSION, entries: list };
  await mkdir(dirname(trustFile), { recursive: true });
  await writeAtomic(trustFile, `${JSON.stringify(document, null, 2)}\n`);
}

/** Check a path+hash pair against the trust map. */
export function checkSourceTrust(
  entries: ReadonlyMap<string, string>,
  filePath: string,
  hash: string,
): SourceTrustVerdict {
  const recorded = entries.get(trustPathFor(filePath));
  if (recorded === undefined) return "untrusted";
  return recorded === hash ? "trusted" : "changed";
}

/** Record a source file's path and current content hash in the trust list. */
export async function trustSourceFile(
  trustFile: string,
  filePath: string,
): Promise<TrustedSourceEntry> {
  const bytes = await readFile(trustPathFor(filePath));
  const entry: TrustedSourceEntry = {
    path: trustPathFor(filePath),
    hash: sourceContentHash(bytes),
  };
  const entries = await readSourceTrust(trustFile);
  entries.set(entry.path, entry.hash);
  await writeSourceTrust(trustFile, entries);
  return entry;
}
