import { describe, expect, it } from "vitest";
import type { Workflow } from "@webcrawler/dsl";
import { compareWithGolden, itemKey } from "../src/index.js";

const customFlow = (dedupeKey?: string): Workflow =>
  ({
    target: {
      schema: "custom",
      fields: [
        { name: "headline", type: "string", required: false },
        { name: "price", type: "string", required: false },
      ],
      ...(dedupeKey ? { dedupeKey } : {}),
      newestFirst: false,
    },
    source: { country: "ZZ", name: "test", url: "https://example.com/" },
    strategies: [{ id: "ui", kind: "ui", steps: [] }],
  }) as unknown as Workflow;

describe("itemKey", () => {
  it("uses the dedupe key's value when there is one", () => {
    expect(itemKey(customFlow("headline"), { headline: "A", price: "1" })).toBe("A");
  });

  it("hashes all target values otherwise: same values, same key; any change, a new key", () => {
    const f = customFlow();
    const a = itemKey(f, { headline: "A", price: "1" });
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    expect(itemKey(f, { price: "1", headline: "A", extra: "ignored" })).toBe(a);
    expect(itemKey(f, { headline: "A", price: "2" })).not.toBe(a);
  });
});

describe("compareWithGolden without a dedupe key", () => {
  it("matches each example to the record that agrees on the most fields", () => {
    const f = customFlow();
    const records = [
      { headline: "A", price: "1" },
      { headline: "B", price: "2" },
    ];
    expect(compareWithGolden(f, { items: records, golden: [{ headline: "B", price: "2" }] }).ok).toBe(true);
    const off = compareWithGolden(f, { items: records, golden: [{ headline: "B", price: "3" }] });
    expect(off.ok).toBe(false);
    expect(off.mismatches).toEqual([{ key: "B", field: "price", expected: "3", actual: "2" }]);
    expect(compareWithGolden(f, { items: records, golden: [{ headline: "C", price: "9" }] }).missing).toEqual(["C"]);
  });
});
