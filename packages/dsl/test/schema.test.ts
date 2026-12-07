import { describe, expect, it } from "vitest";
import { parseFlow, type Flow } from "../src/index.js";
import { rawSampleFlow as sampleFlow } from "./helpers.js";

const firstIssue = (input: unknown) => {
  const r = parseFlow(input);
  if (r.ok) throw new Error("expected parse to fail");
  return r.issues[0]!;
};
const uiSteps = (f: Flow) => f.strategies[1]!.steps as unknown as Record<string, unknown>[];

describe("flow schema", () => {
  it("accepts the sample flow and applies defaults", () => {
    const r = parseFlow(sampleFlow());
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.flow.target.fields.find((f) => f.name === "company_name")?.required).toBe(false);
  });

  it("requires an id on every step, including nested ones", () => {
    const f = sampleFlow();
    const paginate = uiSteps(f)[4] as { steps: { steps: Record<string, unknown>[] }[] };
    delete paginate.steps[0]!.steps[0]!.id;
    expect(firstIssue(f).path).toBe("/strategies/1/steps/4/steps/0/steps/0/id");
  });

  it("rejects unknown step types and Recorder customSteps", () => {
    const f = sampleFlow();
    uiSteps(f)[0] = { id: "x", type: "customStep", name: "anything", parameters: {} };
    expect(firstIssue(f).path).toBe("/strategies/1/steps/0/type");
  });

  it("rejects unknown keys (strict objects), so LLM typos surface", () => {
    const f = sampleFlow();
    uiSteps(f)[2]!.selector = [["a"]];
    expect(firstIssue(f).message).toMatch(/Unrecognized key/);
  });

  it("allows timeouts above the Recorder's 30s cap but not above 10 minutes", () => {
    const f = sampleFlow();
    uiSteps(f)[0]!.timeout = 600_001;
    expect(firstIssue(f).path).toBe("/strategies/1/steps/0/timeout");
  });

  it("rejects bad field names, country codes and empty selector lists", () => {
    const a = sampleFlow();
    a.target.fields[0]!.name = "extra_info.Bad-Key" as never;
    expect(firstIssue(a).path).toBe("/target/fields/0/name");

    const b = sampleFlow();
    b.source.country = "UK1";
    expect(firstIssue(b).path).toBe("/source/country");

    const c = sampleFlow();
    uiSteps(c)[1]!.selectors = [];
    expect(firstIssue(c).path).toBe("/strategies/1/steps/1/selectors");
  });
});
