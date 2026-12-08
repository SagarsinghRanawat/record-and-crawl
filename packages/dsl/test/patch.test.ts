import { describe, expect, it } from "vitest";
import { applyWorkflowPatch, classifyPatch, diffWorkflows, type PatchOperation } from "../src/index.js";
import { sampleWorkflow } from "./helpers.js";

const CLICK = "/strategies/1/steps/2";

describe("JSON Patch helpers", () => {
  it("applies a locator patch without mutating the input", () => {
    const workflow = sampleWorkflow();
    const ops: PatchOperation[] = [{ op: "add", path: `${CLICK}/selectors/0`, value: ["aria/Filings"] }];
    const r = applyWorkflowPatch(workflow, ops);
    expect(r.ok).toBe(true);
    if (r.ok) expect((r.workflow.strategies[1]!.steps[2] as { selectors: unknown[] }).selectors[0]).toEqual(["aria/Filings"]);
    expect((workflow.strategies[1]!.steps[2] as { selectors: unknown[] }).selectors).toHaveLength(3);
  });

  it("rejects patches that produce an invalid flow", () => {
    const r = applyWorkflowPatch(sampleWorkflow(), [{ op: "remove", path: "/target/fields/5" }]);
    expect(r.ok).toBe(false);
  });

  it("rejects malformed paths and failed test ops", () => {
    expect(applyWorkflowPatch(sampleWorkflow(), [{ op: "replace", path: "/strategies/9/steps/0/url", value: "x" }]).ok).toBe(false);
    expect(applyWorkflowPatch(sampleWorkflow(), [{ op: "test", path: "/title", value: "something else" }]).ok).toBe(false);
  });

  it("refuses to touch workflow identity or version", () => {
    const r = applyWorkflowPatch(sampleWorkflow(), [{ op: "replace", path: "/version", value: 9 }]);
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

  it("diffWorkflows produces a patch that reproduces the target", () => {
    const a = sampleWorkflow();
    const b = sampleWorkflow();
    (b.strategies[1]!.steps[2] as { selectors: unknown[] }).selectors.unshift(["aria/Filings"]);
    b.title = "Renamed";
    const ops = diffWorkflows(a, b);
    const r = applyWorkflowPatch(a, ops);
    expect(r.ok && r.workflow).toEqual(b);
    expect(classifyPatch(ops)).toBe("structural"); // title change makes it structural
  });
});
