/**
 * `pretty-task.json` as a document: two sections, read and rewritten one at a
 * time.
 *
 * The file has a settings half and a templates half, and each has exactly one
 * owner — `src/config/settings.ts` and `src/tasks/process/templates.ts`. What
 * they share is this: reading the file as an object, refusing a top-level key
 * neither owner knows, and replacing one section while the other keeps its
 * bytes. It lives in `base` because both owners sit above it and neither may
 * import the other.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { PRETTY_TASK_SCHEMA_ID } from "../../config/settings-schema.js";
import { writeAtomic } from "./atomic.js";

/** The only sections a `pretty-task.json` may hold. */
const TOP_LEVEL_KEYS: ReadonlySet<string> = new Set(["$schema", "settings", "templates"]);

/**
 * The raw object of the file at `filePath`, or `{}` when it does not exist.
 * Nothing inside a section is interpreted here; each owner decodes its own.
 */
export async function readConfigDocument(filePath: string): Promise<Record<string, unknown>> {
  try {
    const text = await readFile(filePath, "utf8");
    const parsed: unknown = JSON.parse(text.replace(/^\uFEFF/, ""));
    if (!isPlainObject(parsed)) {
      throw new Error(
        `${filePath}: the top level must be an object; received ${describeValue(parsed)}`,
      );
    }
    for (const key of Object.keys(parsed)) {
      if (!TOP_LEVEL_KEYS.has(key)) {
        throw new Error(
          `${filePath}: unsupported field ${JSON.stringify(key)}; pretty-task.json only holds "$schema", "settings" and "templates"`,
        );
      }
    }
    return parsed;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return {};
  }
}

/** Write one document atomically, creating its directory first. */
export async function writeConfigDocument(
  filePath: string,
  doc: Record<string, unknown>,
): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  // Every file this package writes references the schema as its first key (ADR-0079):
  // the editor completes and validates the file, and the next load sees no warning.
  const stamped: Record<string, unknown> = { $schema: PRETTY_TASK_SCHEMA_ID };
  for (const [key, value] of Object.entries(doc)) {
    if (key !== "$schema") stamped[key] = value;
  }
  await writeAtomic(filePath, `${JSON.stringify(stamped, null, 2)}\n`);
}

/** `doc` with `section` replaced by `value`, or dropped when `value` is empty. */
export function withSection(
  doc: Record<string, unknown>,
  section: "settings" | "templates",
  value: Record<string, unknown>,
): Record<string, unknown> {
  const next: Record<string, unknown> = {};
  // Key order is the file's own: a reader diffing two versions sees one change.
  for (const key of Object.keys(doc)) {
    if (key === section) continue;
    next[key] = doc[key];
  }
  if (Object.keys(value).length > 0) next[section] = value;
  return next;
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function describeValue(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "an array";
  return typeof value;
}
