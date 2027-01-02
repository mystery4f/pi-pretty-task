/**
 * `pretty-task.schema.json` is the single source of truth for every setting key
 * (ADR-0079, ADR-0080). `@mystery4f/pi-settings` walks it once and hands back the
 * groups and leaf descriptors; this module re-exports them under the names the
 * rest of the package reads, plus the small typed accessors for defaults, enums
 * and bounds. Adding a key means editing the schema, nothing else.
 *
 * The JSON is imported (not read through `fs`) so the bundler inlines it and the
 * module works identically from `src/`, `dist/` and the packed extension.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import {
  type JsonSchemaNode,
  leafAppliesToPlatform,
  type SettingLeaf as PiSettingLeaf,
  readSettingsSchema,
  type SettingGroup,
  type SettingsSchema,
  validateSettingValue,
} from "@mystery4f/pi-settings";
import schemaDocument from "./pretty-task.schema.json" with { type: "json" };

/** The `$id` every `pretty-task.json` written by this package references as `$schema`. */
export const PRETTY_TASK_SCHEMA_ID: string = schemaDocument.$id;

export type SettingGroupName = "process" | "notify" | "shell" | "shortcuts" | "wakebus" | "panel";
export type SettingControlKind = "toggle" | "enum" | "number" | "text" | "shortcut";

/** A settable leaf of `"settings"`, addressed by its dotted key. */
export interface SettingLeaf extends PiSettingLeaf {
  readonly group: SettingGroupName;
  readonly control: SettingControlKind;
  /** Allowed values for a `toggle` or `enum`, in cycle order. */
  readonly values?: readonly string[];
  readonly platform?: "win32" | "posix";
}

/** The parsed `properties.settings` section: groups, leaves and pickers from the schema. */
export const SETTING_SCHEMA: SettingsSchema = readSettingsSchema(
  schemaDocument.properties.settings as unknown as JsonSchemaNode,
  { controls: ["shortcut"] },
);

/** Display groups in schema order (`x-groups`): id, heading and tab label. */
export const SETTING_GROUPS: readonly SettingGroup[] = SETTING_SCHEMA.groups;

/** Every settable leaf, in schema order: the row order of the settings page. */
export const SETTING_LEAVES: readonly SettingLeaf[] =
  SETTING_SCHEMA.leaves as readonly SettingLeaf[];

/** The descriptor behind one dotted key; throws for a key the schema does not declare. */
export function settingLeaf(key: string): SettingLeaf {
  return SETTING_SCHEMA.leaf(key) as SettingLeaf;
}

/** Keys nested one object deep in the file (`shortcuts.tasks`), never top level. */
export function isNestedLeafKey(key: string): boolean {
  return key.includes(".");
}

/**
 * Whether `value` satisfies the leaf's own schema (type, enum, bounds). The
 * cross-key rules — shell/path pairing, shortcut parsing, platform pairing —
 * stay in `settings.ts`; this answers only the per-leaf constraints.
 */
export function isValidSettingValue(key: string, value: unknown): boolean {
  return validateSettingValue(settingLeaf(key), value).ok;
}

export { leafAppliesToPlatform };

/** The schema `default` of one leaf, `undefined` when the schema declares none. */
export function settingDefault(key: string): unknown {
  return settingLeaf(key).default;
}

/** The numeric schema `default` of one leaf; throws when the schema is missing it. */
export function settingDefaultNumber(key: string): number {
  const value = settingDefault(key);
  if (typeof value !== "number") {
    throw new Error(`pretty-task.schema.json: setting ${key} has no numeric default`);
  }
  return value;
}

/** The allowed values of an enum leaf, in schema order. */
export function settingValues(key: string): readonly string[] | undefined {
  return settingLeaf(key).values;
}

/** The lower bound of a numeric leaf, `undefined` when the schema sets none. */
export function settingMinimum(key: string): number | undefined {
  return settingLeaf(key).schema.minimum;
}

/** The upper bound of a numeric leaf, `undefined` when the schema sets none. */
export function settingMaximum(key: string): number | undefined {
  return settingLeaf(key).schema.maximum;
}

/** The numeric lower bound of a leaf; throws when the schema is missing it. */
export function settingMinimumNumber(key: string): number {
  const value = settingMinimum(key);
  if (value === undefined) {
    throw new Error(`pretty-task.schema.json: setting ${key} has no minimum`);
  }
  return value;
}

/** The numeric upper bound of a leaf; throws when the schema is missing it. */
export function settingMaximumNumber(key: string): number {
  const value = settingMaximum(key);
  if (value === undefined) {
    throw new Error(`pretty-task.schema.json: setting ${key} has no maximum`);
  }
  return value;
}
