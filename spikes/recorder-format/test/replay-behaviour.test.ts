/**
 * Pins how @puppeteer/replay treats superset data. These facts drive ADR 0001.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { JSONStringifyExtension, RunnerExtension, createRunner, parse, parseStep, stringify, stripSourceMap, type Schema } from "@puppeteer/replay";

const recording = JSON.parse(readFileSync(new URL("../fixtures/devtools-recording.json", import.meta.url), "utf8"));

describe("@puppeteer/replay behaviour", () => {
  it("parses a plain DevTools recording and keeps multi-candidate selectors", () => {
    const flow = parse(recording);
    const click = flow.steps.find((s) => s.type === "click") as Schema.ClickStep;
    expect(click.selectors).toHaveLength(4);
    expect(click.selectors[0]).toEqual(["aria/Company filings"]);
  });

  it("drops unknown fields on standard steps", () => {
    const step = parseStep({ type: "click", selectors: [["#a"]], offsetX: 1, offsetY: 1, fingerprint: { tag: "a" }, mode: "browser" });
    expect(step).not.toHaveProperty("fingerprint");
    expect(step).not.toHaveProperty("mode");
  });

  it("rejects unknown step types", () => {
    expect(() => parseStep({ type: "forEach", steps: [] })).toThrow(/not supported/);
  });

  it("keeps arbitrary nested data in customStep.parameters", () => {
    const params = { itemSelectors: [["li"]], steps: [{ type: "click", selectors: [["a"]], offsetX: 1, offsetY: 1 }] };
    const step = parseStep({ type: "customStep", name: "webcrawler.forEach", parameters: params }) as Schema.CustomStep;
    expect(step.parameters).toEqual(params);
  });

  it("does not parse selectors on customStep (they must live inside parameters)", () => {
    const step = parseStep({ type: "customStep", name: "x", parameters: {}, selectors: [["a"]] });
    expect(step).not.toHaveProperty("selectors");
  });

  it("drops unknown top-level recording fields", () => {
    const flow = parse({ ...recording, flowId: "abc", version: 3 });
    expect(flow).not.toHaveProperty("flowId");
  });

  it("caps step timeouts at 30s", () => {
    expect(() => parse({ title: "t", steps: [{ type: "navigate", url: "https://x.test", timeout: 60_000 }] })).toThrow(/Timeout/);
  });

  it("stringifies flows containing customSteps to JSON (after stripping the source-map comment)", async () => {
    const flow = parse({ ...recording, steps: [...recording.steps, { type: "customStep", name: "webcrawler.extract", parameters: { fields: [] } }] });
    const text = await stringify(flow, { extension: new JSONStringifyExtension() });
    expect(text).toContain("//# recorderSourceMap=");
    expect(JSON.parse(stripSourceMap(text)).steps.at(-1).name).toBe("webcrawler.extract");
  });

  it("hands every step (customStep included) to a RunnerExtension without needing Puppeteer", async () => {
    const seen: string[] = [];
    class Recording extends RunnerExtension {
      override async runStep(step: Schema.Step) {
        seen.push(step.type === "customStep" ? `custom:${step.name}` : step.type);
      }
    }
    const flow = parse({ ...recording, steps: [...recording.steps, { type: "customStep", name: "webcrawler.extract", parameters: {} }] });
    const runner = await createRunner(flow, new Recording());
    await runner.run();
    expect(seen).toEqual(["setViewport", "navigate", "waitForElement", "click", "waitForElement", "custom:webcrawler.extract"]);
  });
});
