/**
 * The Field rules in one plain object, for code that cannot import this package: the recorder hands it to the
 * in-page toolbar, so a key the toolbar accepts is one the Workflow accepts too.
 */
import {
  CUSTOM_KEY_PATTERN,
  DEFAULT_DEDUPE_KEYS,
  EXTRA_INFO_PREFIX,
  EXTRACTABLE_ROOT_FIELDS,
  REQUIRED_TARGET_FIELDS,
  RESERVED_FIELD_NAMES,
  type FieldSchema,
} from "./constants.js";

export interface FieldRules {
  /** Source of the pattern a custom key (and an `extra_info.` key) must match. */
  customKeyPattern: string;
  /** Names a custom key may not take. */
  reserved: string[];
  /** The filings Fields, in the order to offer them. */
  filingsFields: string[];
  /** Filings Fields every filings Workflow must have. */
  requiredFilingsFields: string[];
  extraInfoPrefix: string;
  /** Default dedupe key of a filings Workflow: the first of these it has. */
  defaultDedupeKeys: string[];
}

export function fieldRules(): FieldRules {
  return {
    customKeyPattern: CUSTOM_KEY_PATTERN.source,
    reserved: [...RESERVED_FIELD_NAMES],
    filingsFields: [...EXTRACTABLE_ROOT_FIELDS],
    requiredFilingsFields: [...REQUIRED_TARGET_FIELDS],
    extraInfoPrefix: EXTRA_INFO_PREFIX,
    defaultDedupeKeys: [...DEFAULT_DEDUPE_KEYS],
  };
}

/** The dedupe key a Workflow gets when the person picks none. Custom Workflows tell records apart by all values. */
export function defaultDedupeKey(schema: FieldSchema, fieldNames: readonly string[]): string | undefined {
  if (schema !== "filings") return undefined;
  return DEFAULT_DEDUPE_KEYS.find((k) => fieldNames.includes(k));
}
