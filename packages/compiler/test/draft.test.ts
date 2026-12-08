import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { Workflow, WorkflowStep } from "@webcrawler/dsl";
import { Recording } from "@webcrawler/recordings";
import { compileDraft, slug } from "../src/index.js";

/** A real Recording made on the Practice site (see packages/recorder/test/drive.ts). */
const recordingInput = (): Recording =>
  Recording.parse(JSON.parse(readFileSync(new URL("./fixtures/fixture-site.bundle.json", import.meta.url), "utf8")));

const outline = (steps: WorkflowStep[]): unknown[] =>
  steps.map((s) => ("steps" in s ? { [s.id]: outline(s.steps) } : `${s.id}:${s.type}`));

describe("rule-based draft compiler", () => {
  it("turns the fixture recording into a valid, readable flow", () => {
    const r = compileDraft(recordingInput(), { country: "GB", sourceName: "Fixture Exchange" });
    expect(r.issues).toEqual([]);
    expect(r.valid).toBe(true);
    expect(r.warnings).toEqual([]);
    const workflow = r.workflow as unknown as Workflow;
    expect(outline(workflow.strategies[0]!.steps)).toEqual([
      "set-viewport:setViewport",
      "open-markets:navigate",
      "wait-company-filings:waitForElement",
      "click-company-filings:click",
      "wait-list:waitForElement",
      { pages: [{ "each-item": ["extract-item-fields:extract", "download-document:download"] }] },
    ]);
  });

  it("derives target fields, types and the dedupe key from the annotations", () => {
    const workflow = compileDraft(recordingInput(), { country: "GB", sourceName: "Fixture Exchange" }).workflow as unknown as Workflow;
    expect(workflow.target.dedupeKey).toBe("filing_id");
    const types = Object.fromEntries(workflow.target.fields.map((f) => [f.name, `${f.type}${f.required ? "!" : ""}`]));
    expect(types).toEqual({
      title: "string!",
      document_url: "url!",
      filing_date: "date!",
      company_name: "string!",
      "extra_info.category": "string",
      filing_id: "string!",
    });
  });

  it("uses item-relative selectors and sensible transforms", () => {
    const workflow = compileDraft(recordingInput(), { country: "GB", sourceName: "Fixture Exchange" }).workflow as unknown as Workflow;
    const pages = workflow.strategies[0]!.steps.find((s) => s.id === "pages") as Extract<WorkflowStep, { type: "paginate" }>;
    const loop = pages.steps[0] as Extract<WorkflowStep, { type: "forEach" }>;
    const extract = loop.steps[0] as Extract<WorkflowStep, { type: "extract" }>;
    const byField = Object.fromEntries(extract.fields.map((f) => [f.field, f]));
    expect(byField.document_url).toEqual({
      field: "document_url",
      selectors: [["a.title"], [".title"], ["a"]],
      attribute: "href",
      transforms: ["trim", "absoluteUrl"],
    });
    expect(byField.filing_id).toEqual({ field: "filing_id", attribute: "data-filing-id", transforms: ["trim"] });
    expect(byField.filing_date).toMatchObject({ attribute: "datetime", transforms: ["trim", "date"] });
  });

  it("drops actions recorded after annotation started and clicks on the next-page control", () => {
    const b = recordingInput();
    const listAt = b.annotations.list!.at;
    const tileClick = b.actions[1]!;
    b.actions.push(
      { ...tileClick, seq: 3, at: listAt + 1, label: "late click" },
      { ...tileClick, seq: 4, at: listAt - 1, step: { ...(tileClick.step as object), selectors: b.annotations.nextPage!.selectors } as never },
    );
    const r = compileDraft(b, { country: "GB", sourceName: "Fixture Exchange" });
    expect(r.valid).toBe(true);
    expect(r.warnings).toEqual([
      'dropped click #3 ("late click"): recorded after annotation started',
      "dropped click #4 on the next-page control: pagination handles it",
    ]);
  });

  it("reports an invalid draft when the document link was not marked", () => {
    const b = recordingInput();
    b.annotations.fields = b.annotations.fields.filter((f) => f.field !== "document_url");
    const r = compileDraft(b, { country: "GB", sourceName: "Fixture Exchange" });
    expect(r.valid).toBe(false);
    expect(r.warnings).toContain("document_url was not marked; mark the document link and make the Recording again");
    expect(r.issues.map((i) => i.message)).toContain('required root field "document_url" must be declared');
  });

  it("makes ids from labels", () => {
    expect(slug("Company filings ›")).toBe("company-filings");
    expect(slug("Ünïcödé — Report (2026)")).toBe("unicode-report-2026");
  });
});
