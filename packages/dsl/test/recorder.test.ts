import { describe, expect, it } from "vitest";
import { parse, StepType, type Schema } from "@puppeteer/replay";
import { checkWorkflow, exportToRecorder, importFromRecorder, RecorderFormatError, type Workflow, type ImportDefaults } from "../src/index.js";
import { devtoolsRecording, sampleWorkflow } from "./helpers.js";

const defaults: ImportDefaults = {
  flowId: "recorded",
  source: { country: "GB", name: "Example Exchange", url: "https://example.test/markets" },
  target: { schema: "filings", fields: [{ name: "document_url", type: "url", required: true }], dedupeKey: "document_url", newestFirst: false },
};

const roundTrip = (workflow: Workflow, strategyId?: string) => {
  const json = JSON.parse(JSON.stringify(exportToRecorder(workflow, strategyId)));
  const r = importFromRecorder(json);
  if (!r.ok) throw new Error(JSON.stringify(r.issues));
  return r.workflow;
};

describe("Recorder converter", () => {
  it("imports a plain DevTools recording with generated, unique step ids", () => {
    const r = importFromRecorder(devtoolsRecording(), defaults);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const ids = r.workflow.strategies[0]!.steps.map((s) => s.id);
    expect(ids).toEqual(["setViewport-1", "navigate-1", "waitForElement-1", "click-1", "waitForElement-2"]);
    // Structurally valid, but not runnable yet: nothing extracts document_url until the user annotates.
    expect(checkWorkflow(r.workflow).map((i) => i.message)).toContain('strategy "ui" never produces required field "document_url"');
  });

  it("requires defaults for plain recordings and rejects invalid Recorder JSON", () => {
    expect(() => importFromRecorder(devtoolsRecording())).toThrow(RecorderFormatError);
    expect(() => importFromRecorder({ title: "x" })).toThrow(/not a valid Recorder recording/);
  });

  it("exports Recorder JSON that @puppeteer/replay accepts, with long timeouts clamped", () => {
    const exported = exportToRecorder(sampleWorkflow());
    expect(() => parse(exported)).not.toThrow();
    expect(exported.timeout).toBe(30_000);
    const nav = exported.steps.find((s) => s.type === "navigate");
    expect(nav?.timeout).toBe(30_000);
  });

  it("round-trips the whole workflow losslessly (both strategies, long timeouts, fingerprints)", () => {
    expect(roundTrip(sampleWorkflow())).toEqual(sampleWorkflow());
    expect(roundTrip(sampleWorkflow(), "api")).toEqual(sampleWorkflow());
  });

  it("keeps step metadata attached when steps are reordered in DevTools", () => {
    const exported = JSON.parse(JSON.stringify(exportToRecorder(sampleWorkflow()))) as Schema.UserFlow;
    // steps: [flowMeta, meta(nav), nav, meta(waitTile), waitTile, meta(click), click, meta(waitList), waitList, paginate]
    // Move the click pair to the front, as a user dragging it in DevTools would (the meta moves with it).
    const pair = exported.steps.splice(5, 2);
    exported.steps.splice(1, 0, ...pair);
    const r = importFromRecorder(exported);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const click = r.workflow.strategies[1]!.steps[0]!;
    expect(click).toMatchObject({ id: "open-filings", type: "click", mode: "browser", fingerprint: { tag: "a" } });
  });

  it("rejects a step meta that is not followed by a standard step", () => {
    const exported = exportToRecorder(sampleWorkflow());
    exported.steps.push({ type: StepType.CustomStep, name: "webcrawler.step", parameters: { id: "dangling" } });
    expect(() => importFromRecorder(exported)).toThrow(/no step to attach to/);
  });

  it("rejects foreign customSteps", () => {
    const exported = exportToRecorder(sampleWorkflow());
    exported.steps.push({ type: StepType.CustomStep, name: "someone.else", parameters: {} });
    expect(() => importFromRecorder(exported)).toThrow(/unsupported customStep "someone.else"/);
  });
});
