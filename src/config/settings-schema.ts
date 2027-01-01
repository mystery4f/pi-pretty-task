/**
 * `pretty-task.schema.json` is the single source of truth for every setting key
 * (ADR-0079). This module walks it once and hands out the leaf descriptors the
 * rest of the package reads: `settings.ts` derives its key list, env mapping and
 * validation from it, and the settings page derives its rows from the same
 * leaves. Adding a key means editing the schema, nothing else.
 *
 * The JSON is imported (not read through `fs`) so the bundler inlines it and the
 * module works identically from `src/`, `dist/` and the packed extension.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { Compile } from "typebox/compile";
import schemaDocument from "./pretty-task.schema.json" with { type: "json" };

/** The `$id` every `pretty-task.json` written by this package references as `$schema`. */
export const PRETTY_TASK_SCHEMA_ID: string = schemaDocument.$id;

export type SettingGroupName = "process" | "notify" | "shell" | "shortcuts" | "wakebus" | "panel";
export type SettingControlKind = "toggle" | "enum" | "number" | "text" | "shortcut";

/** One leaf node of the schema, with this package's `x-` annotations. */
interface RawSettingSchema {
  readonly type: string;
  readonly enum?: readonly string[];
  readonly default?: unknown;
  readonly properties?: Record<string, RawSettingSchema>;
  readonly "x-label": string;
  readonly "x-summary": string;
  readonly "x-group": SettingGroupName;
  readonly "x-control": SettingControlKind;
  readonly "x-platform"?: "win32" | "posix";
  readonly "x-env"?: string;
  readonly "x-reload"?: boolean;
  readonly "x-error"?: string;
}

/** A settable leaf of `"settings"`, addressed by its dotted key. */
export interface SettingLeaf {
  readonly key: string;
  readonly label: string;
  readonly summary: string;
  readonly group: SettingGroupName;
  readonly control: SettingControlKind;
  /** Allowed values for a `toggle` or `enum`, in cycle order. */
  readonly values?: readonly string[];
  readonly platform?: "win32" | "posix";
  readonly env?: string;
  readonly reload: boolean;
  readonly default?: unknown;
  /** The sentence fragment a validation error uses (`must be …`). */
  readonly error?: string;
  readonly schema: RawSettingSchema;
}

const settingsProperties = schemaDocument.properties.settings.properties as unknown as Record<
  string,
  RawSettingSchema
>;

function toLeaf(key: string, schema: RawSettingSchema): SettingLeaf {
  return {
    key,
    label: schema["x-label"],
    summary: schema["x-summary"],
    group: schema["x-group"],
    control: schema["x-control"],
    ...(schema.enum !== undefined ? { values: schema.enum } : {}),
    ...(schema["x-platform"] !== undefined ? { platform: schema["x-platform"] } : {}),
    ...(schema["x-env"] !== undefined ? { env: schema["x-env"] } : {}),
    reload: schema["x-reload"] === true,
    ...(schema.default !== undefined ? { default: schema.default } : {}),
    ...(schema["x-error"] !== undefined ? { error: schema["x-error"] } : {}),
    schema,
  };
}

function collectLeaves(): readonly SettingLeaf[] {
  const leaves: SettingLeaf[] = [];
  for (const [name, node] of Object.entries(settingsProperties)) {
    if (node.properties === undefined) {
      leaves.push(toLeaf(name, node));
      continue;
    }
    for (const [childName, child] of Object.entries(node.properties)) {
      leaves.push(toLeaf(`${name}.${childName}`, child));
    }
  }
  return leaves;
}

/** Every settable leaf, in schema order: the row order of the settings page. */
export const SETTING_LEAVES: readonly SettingLeaf[] = collectLeaves();

const LEAF_BY_KEY: ReadonlyMap<string, SettingLeaf> = new Map(
  SETTING_LEAVES.map((leaf) => [leaf.key, leaf]),
);

/** The descriptor behind one dotted key; throws for a key the schema does not declare. */
export function settingLeaf(key: string): SettingLeaf {
  const leaf = LEAF_BY_KEY.get(key);
  if (leaf === undefined) throw new Error(`no setting leaf for ${key} in pretty-task.schema.json`);
  return leaf;
}

/** Keys nested one object deep in the file (`shortcuts.tasks`), never top level. */
export function isNestedLeafKey(key: string): boolean {
  return key.includes(".");
}

const validators = new Map<string, ReturnType<typeof Compile>>();

/**
 * Whether `value` satisfies the leaf's own schema (type, enum, bounds). The
 * cross-key rules — shell/path pairing, shortcut parsing, platform pairing —
 * stay in `settings.ts`; this answers only the per-leaf constraints.
 */
export function isValidSettingValue(key: string, value: unknown): boolean {
  let validator = validators.get(key);
  if (validator === undefined) {
    validator = Compile(settingLeaf(key).schema as unknown as Parameters<typeof Compile>[0]);
    validators.set(key, validator);
  }
  return validator.Check(value);
}
