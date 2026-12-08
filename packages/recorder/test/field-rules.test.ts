import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { DEFAULT_DEDUPE_KEYS, EXTRACTABLE_ROOT_FIELDS, REQUIRED_TARGET_FIELDS, RESERVED_FIELD_NAMES } from "@webcrawler/dsl";

// The toolbar gets the Field rules in its start-up configuration (behaviour: cli/test/field-rules-e2e.test.ts). A copy
// in the toolbar would drift from the format package, so none of their names may appear in it as a string.
it("the toolbar holds no copy of the Field rules", () => {
  const toolbar = readFileSync(new URL("../injected/recorder.js", import.meta.url), "utf8");
  const names = new Set<string>([...RESERVED_FIELD_NAMES, ...EXTRACTABLE_ROOT_FIELDS, ...REQUIRED_TARGET_FIELDS, ...DEFAULT_DEDUPE_KEYS]);
  names.delete("title"); // also the key the toolbar suggests for a heading in a custom Recording
  const copies = [...names].filter((n) => new RegExp(`["'\`]${n}["'\`]`).test(toolbar));
  expect(copies).toEqual([]);
});
