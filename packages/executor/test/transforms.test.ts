import { describe, expect, it } from "vitest";
import { applyRegex, applyTransforms, toIsoDate } from "../src/index.js";

describe("transforms", () => {
  it("normalizes dates without timezone drift", () => {
    expect(toIsoDate("2026-11-30")).toBe("2026-11-30");
    expect(toIsoDate("2026-11-30T23:30:00-05:00")).toBe("2026-11-30");
    expect(toIsoDate("30 Nov 2026")).toBe("2026-11-30");
    expect(toIsoDate("not a date")).toBeNull();
  });

  it("applies transforms in order", () => {
    expect(applyTransforms("  /docs/a.pdf \n", ["trim", "absoluteUrl"], "https://x.test/filings")).toBe("https://x.test/docs/a.pdf");
    expect(applyTransforms(" ACME  plc ", ["trim", "lowercase"], "https://x.test")).toBe("acme plc");
    expect(applyTransforms("GBP 1,234.50", ["number"], "https://x.test")).toBe("1234.5");
    expect(applyTransforms("n/a", ["number"], "https://x.test")).toBeNull();
    expect(applyTransforms(null, ["trim"], "https://x.test")).toBeNull();
  });

  it("keeps the first capture group of a regex", () => {
    expect(applyRegex("Filing ref: F-2026-0001 (final)", "ref: (\\S+)")).toBe("F-2026-0001");
    expect(applyRegex("2026", "\\d+")).toBe("2026");
    expect(applyRegex("abc", "\\d+")).toBeNull();
  });
});
