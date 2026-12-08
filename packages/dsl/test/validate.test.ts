import { describe, expect, it } from "vitest";
import { checkWorkflow, workflowJsonSchema, parseRequestIdentity, validateWorkflow, type Workflow } from "../src/index.js";
import { sampleWorkflow } from "./helpers.js";
import { readFileSync } from "node:fs";

const issuesOf = (f: Workflow) => {
  const r = validateWorkflow(f);
  return r.ok ? [] : r.issues.map((i) => `${i.path}: ${i.message}`);
};
type Loose = Record<string, unknown> & { steps: Loose[]; fields: Loose[] };
const ui = (f: Workflow) => f.strategies[1]!.steps as unknown as Loose[];
const forEachSteps = (f: Workflow) => ui(f)[4]!.steps[0]!.steps;

describe("semantic validation", () => {
  it("passes the sample flow", () => {
    expect(issuesOf(sampleWorkflow())).toEqual([]);
  });

  it("flags duplicate step ids across strategies", () => {
    const f = sampleWorkflow();
    ui(f)[0]!.id = "list-api";
    expect(issuesOf(f)).toContain('/strategies/1/steps/0/id: step id "list-api" is also used at /strategies/0/steps/0');
  });

  it("flags extracted fields that are not declared in the target", () => {
    const f = sampleWorkflow();
    forEachSteps(f)[0]!.fields[3]!.field = "extra_info.undeclared";
    expect(issuesOf(f)).toContain('/strategies/1/steps/4/steps/0/steps/0/fields/3/field: field "extra_info.undeclared" is not declared in target.fields');
  });

  it("flags a strategy that never produces a required field", () => {
    const f = sampleWorkflow();
    forEachSteps(f)[0]!.fields.splice(2, 1); // drop filing_date
    expect(issuesOf(f)).toContain('/strategies/1: strategy "ui" never produces required field "filing_date"');
  });

  it("defaults to the filings schema, which refuses keys outside its vocabulary", () => {
    const f = sampleWorkflow();
    expect(f.target.schema).toBe("filings");
    f.target.fields.push({ name: "headline", type: "string", required: false });
    expect(issuesOf(f)).toEqual([
      `/target/fields/${f.target.fields.length - 1}/name: "headline" is not a filings field: use a root field or extra_info.<key>, or schema "custom"`,
    ]);
  });

  it("custom schema: any snake_case key, no document_url, optional dedupe key, reserved names refused", () => {
    const f = sampleWorkflow();
    f.target.schema = "custom";
    delete f.target.dedupeKey;
    f.target.fields = f.target.fields.filter((x) => !x.name.startsWith("extra_info.")).map((x) => ({ ...x, required: false }));
    // Drop the extra_info extraction and the api strategy's mapping of it.
    forEachSteps(f)[0]!.fields = forEachSteps(f)[0]!.fields.filter((x) => !String(x.field).startsWith("extra_info."));
    f.strategies = [f.strategies[1]!];
    expect(issuesOf(f)).toEqual([]);

    f.target.fields.push({ name: "run_id", type: "string", required: false });
    expect(issuesOf(f).some((i) => i.includes('"run_id" is added to every record by the crawler'))).toBe(true);
  });

  it("filings Workflows need a dedupe key", () => {
    const f = sampleWorkflow();
    delete f.target.dedupeKey;
    expect(issuesOf(f)).toContain("/target/dedupeKey: filings Workflows need a dedupeKey");
  });

  it("requires document_url to be declared and required", () => {
    const f = sampleWorkflow();
    f.target.fields[5]!.required = false;
    expect(issuesOf(f)).toContain('/target/fields/5/required: "document_url" must be required');
  });

  it("flags downloads of non-url fields and downloads before the field exists", () => {
    const f = sampleWorkflow();
    forEachSteps(f)[1]!.field = "title";
    expect(issuesOf(f)).toContain('/strategies/1/steps/4/steps/0/steps/1/field: download field "title" must have type "url"');

    const g = sampleWorkflow();
    forEachSteps(g).reverse();
    expect(issuesOf(g)).toContain('/strategies/1/steps/4/steps/0/steps/0/field: "document_url" is downloaded before any step produces it');
  });

  it("flags extract scopes that are not an enclosing forEach variable", () => {
    const f = sampleWorkflow();
    forEachSteps(f)[0]!.scope = "row";
    expect(issuesOf(f)).toContain('/strategies/1/steps/4/steps/0/steps/0/scope: scope "row" is not an enclosing forEach variable');
  });

  it("enforces browser-only steps and api-only strategies", () => {
    const f = sampleWorkflow();
    ui(f)[2]!.mode = "http";
    expect(issuesOf(f)).toContain('/strategies/1/steps/2/mode: "click" needs a browser and cannot run in http mode');

    const g = sampleWorkflow();
    (g.strategies[0]!.steps as unknown as Loose[]).unshift({ id: "nav", type: "navigate", url: "https://x.test" } as unknown as Loose);
    expect(issuesOf(g)).toContain('/strategies/0/steps/0/type: "navigate" is not allowed in an api strategy (only httpRequest, download)');
  });

  it("checks pagination needs and template variables", () => {
    const f = sampleWorkflow();
    delete ui(f)[4]!.selectors;
    expect(issuesOf(f)).toContain('/strategies/1/steps/4/selectors: "nextButton" pagination needs selectors');

    const g = sampleWorkflow();
    (g.strategies[0]!.steps[0] as { url: string }).url = "https://example.test/api?q={{company}}";
    expect(issuesOf(g)).toContain('/strategies/0/steps/0/url: template variable "{{company}}" is not in scope');
  });

  it("checkWorkflow returns no schema issues, only semantic ones", () => {
    const f = sampleWorkflow();
    f.target.dedupeKey = "company_identifier";
    expect(checkWorkflow(f).every((i) => i.kind === "semantic")).toBe(true);
    expect(issuesOf(f)).toContain('/target/dedupeKey: dedupeKey "company_identifier" is not a declared field');
  });
});

describe("JSON Schema export", () => {
  it("matches the committed schema/flow.schema.json (run `npm run gen:schema -w @webcrawler/dsl` after schema changes)", () => {
    const committed = JSON.parse(readFileSync(new URL("../schema/flow.schema.json", import.meta.url), "utf8"));
    expect(workflowJsonSchema()).toEqual(committed);
  });

  it("keeps the field-name rule in the exported schema", () => {
    expect(JSON.stringify(workflowJsonSchema())).toContain("^(extra_info\\\\.)?[a-z][a-z0-9_]{0,63}$");
  });
});

describe("request identity", () => {
  it("parses a User-Agent and Name: value lines", () => {
    expect(parseRequestIdentity(" Example research@example.com ", "From: research@example.com\n\nAccept-Language:  en-GB ")).toEqual({
      ok: true,
      identity: { userAgent: "Example research@example.com", headers: { From: "research@example.com", "Accept-Language": "en-GB" } },
    });
    expect(parseRequestIdentity("", "  ")).toEqual({ ok: true, identity: undefined });
  });

  it("refuses credentials, cookies, a User-Agent header and malformed lines", () => {
    for (const [lines, msg] of [
      ["Authorization: Bearer x", /no passwords, tokens or cookies/],
      ["cookie: a=b", /no passwords, tokens or cookies/],
      ["User-Agent: x", /its own box/],
      ["just text", /Name: value/],
      ["Bad Name: x", /not a valid header name/],
      ["From: a\nfrom: b", /given twice/],
    ] as const) {
      const r = parseRequestIdentity("", lines);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error).toMatch(msg);
    }
  });

  it("the workflow validator refuses forbidden headers too", () => {
    const workflow = { ...sampleWorkflow(), request: { headers: { Cookie: "a=b" } } };
    const r = validateWorkflow(workflow);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.map((i) => i.path)).toContain("/request/headers/Cookie");
  });
});
