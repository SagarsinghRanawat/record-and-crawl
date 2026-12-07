import { describe, expect, it } from "vitest";
import { applyFlowPatch, classifyPatch, diffFlows, type PatchOperation } from "../src/index.js";
import { sampleFlow } from "./helpers.js";

const CLICK = "/strategies/1/steps/2";

describe("JSON Patch helpers", () => {
  it("applies a locator patch without mutating the input", () => {
    const flow = sampleFlow();
    const ops: PatchOperation[] = [{ op: "add", path: `${CLICK}/selectors/0`, value: ["aria/Filings"] }];
    const r = applyFlowPatch(flow, ops);
    expect(r.ok).toBe(true);
    if (r.ok) expect((r.flow.strategies[1]!.steps[2] as { selectors: unknown[] }).selectors[0]).toEqual(["aria/Filings"]);
    expect((flow.strategies[1]!.steps[2] as { selectors: unknown[] }).selectors).toHaveLength(3);
  });

  it("rejects patches that produce an invalid flow", () => {
    const r = applyFlowPatch(sampleFlow(), [{ op: "remove", path: "/target/fields/5" }]);
    expect(r.ok).toBe(false);
  });

  it("rejects malformed paths and failed test ops", () => {
    expect(applyFlowPatch(sampleFlow(), [{ op: "replace", path: "/strategies/9/steps/0/url", value: "x" }]).ok).toBe(false);
    expect(applyFlowPatch(sampleFlow(), [{ op: "test", path: "/title", value: "something else" }]).ok).toBe(false);
  });

  it("refuses to touch flow identity or version", () => {
    const r = applyFlowPatch(sampleFlow(), [{ op: "replace", path: "/version", value: 9 }]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues[0]!.message).toMatch(/may not modify \/version/);
  });

  it("classifies selector/fingerprint/timeout edits as locator patches", () => {
    expect(
      classifyPatch([
        { op: "replace", path: `${CLICK}/selectors/1/0`, value: "[data-qa=filings]" },
        { op: "replace", path: `${CLICK}/fingerprint/text`, value: "Filings" },
        { op: "replace", path: "/strategies/1/steps/4/steps/0/itemSelectors/0", value: ["ol.results > li"] },
        { op: "replace", path: "/strategies/1/steps/4/steps/0/steps/0/fields/1/selectors/0", value: ["h3 a"] },
        { op: "add", path: "/strategies/1/steps/0/timeout", value: 90000 },
      ]),
    ).toBe("locator");
  });

  it("classifies step, field, mode and strategy changes as structural", () => {
    expect(classifyPatch([{ op: "remove", path: "/strategies/1/steps/1" }])).toBe("structural");
    expect(classifyPatch([{ op: "replace", path: `${CLICK}/mode`, value: "http" }])).toBe("structural");
    expect(classifyPatch([{ op: "replace", path: "/strategies/1/steps/4/steps/0/steps/0/fields/1/attribute", value: "title" }])).toBe("structural");
    expect(classifyPatch([{ op: "move", from: "/strategies/1", path: "/strategies/0" }])).toBe("structural");
    // "selectors" that is not a step/field key (e.g. a target field literally named so) is not a locator path
    expect(classifyPatch([{ op: "replace", path: "/target/selectors", value: 1 }])).toBe("structural");
  });

  it("diffFlows produces a patch that reproduces the target", () => {
    const a = sampleFlow();
    const b = sampleFlow();
    (b.strategies[1]!.steps[2] as { selectors: unknown[] }).selectors.unshift(["aria/Filings"]);
    b.title = "Renamed";
    const ops = diffFlows(a, b);
    const r = applyFlowPatch(a, ops);
    expect(r.ok && r.flow).toEqual(b);
    expect(classifyPatch(ops)).toBe("structural"); // title change makes it structural
  });
});
