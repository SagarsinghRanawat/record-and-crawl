import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser } from "playwright";
import { validateFlow, type Flow } from "@webcrawler/dsl";
import { FILINGS, startFixtureSite, type FixtureSite } from "@webcrawler/fixture-site";
import { compareWithGolden, launchBrowser, replayFlow, StepError } from "../src/index.js";

let site: FixtureSite;
let browser: Browser;

beforeAll(async () => {
  site = await startFixtureSite();
  browser = await launchBrowser();
});
afterAll(async () => {
  await browser.close();
  await site.close();
});

/** Hand-written flow for the fixture site (the same shape the draft compiler produces). */
function fixtureFlow(overrides: { tileSelectors?: string[][]; maxPages?: number } = {}): Flow {
  const r = validateFlow({
    flowFormat: "webcrawler.flow/v1",
    flowId: "fixture-filings",
    version: 1,
    title: "Fixture filings",
    source: { country: "GB", name: "Fixture Exchange", url: `${site.url}/markets` },
    target: {
      fields: [
        { name: "filing_id", type: "string", required: true },
        { name: "title", type: "string", required: true },
        { name: "filing_date", type: "date", required: true },
        { name: "document_url", type: "url", required: true },
      ],
      dedupeKey: "filing_id",
    },
    constants: {},
    strategies: [
      {
        id: "ui",
        kind: "ui",
        steps: [
          { id: "open", type: "navigate", url: `${site.url}/markets` },
          { id: "click-tile", type: "click", selectors: overrides.tileSelectors ?? [['[data-testid="filings-tile"]']], offsetX: 5, offsetY: 5 },
          { id: "wait-list", type: "waitForElement", selectors: [["ul.filings-list > li.filing"]], operator: ">=", count: 1 },
          {
            id: "pages",
            type: "paginate",
            strategy: "nextButton",
            selectors: [['aria/Next page[role="link"]'], ["a.next"]],
            maxPages: overrides.maxPages ?? 10,
            steps: [
              {
                id: "each",
                type: "forEach",
                as: "item",
                itemSelectors: [["ul.filings-list > li.filing"]],
                steps: [
                  {
                    id: "fields",
                    type: "extract",
                    scope: "item",
                    fields: [
                      { field: "filing_id", attribute: "data-filing-id" },
                      { field: "title", selectors: [["a.title"]], transforms: ["trim"] },
                      { field: "filing_date", selectors: [["time"]], attribute: "datetime", transforms: ["date"] },
                      { field: "document_url", selectors: [["a.title"]], attribute: "href", transforms: ["absoluteUrl"] },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  });
  if (!r.ok) throw new Error(JSON.stringify(r.issues));
  return r.flow;
}

describe("minimal replay on the fixture site", () => {
  it("walks the tile, paginates and extracts every filing once", async () => {
    const result = await replayFlow(fixtureFlow(), { browser });
    expect(result.records.map((r) => r.filing_id)).toEqual(FILINGS.map((f) => f.id));
    expect(result.records[0]).toEqual({
      filing_id: FILINGS[0]!.id,
      title: FILINGS[0]!.name,
      filing_date: FILINGS[0]!.date,
      document_url: `${site.url}${FILINGS[0]!.file}`,
    });
    expect(result.events.filter((e) => e.type === "page").length).toBe(3);
    expect(result.events.some((e) => e.type === "fallback-selector")).toBe(false);
  });

  it("falls back to the next selector candidate and reports it", async () => {
    const flow = fixtureFlow({ tileSelectors: [['[data-testid="renamed-tile"]'], ['aria/Company filings[role="link"]']], maxPages: 1 });
    const result = await replayFlow(flow, { browser });
    expect(result.records).toHaveLength(10);
    expect(result.events).toContainEqual({ type: "fallback-selector", id: "click-tile", candidate: 1, selector: ['aria/Company filings[role="link"]'] });
  });

  it("stops at maxRecords and respects maxPages", async () => {
    expect((await replayFlow(fixtureFlow(), { browser, maxRecords: 3 })).records).toHaveLength(3);
    expect((await replayFlow(fixtureFlow({ maxPages: 2 }), { browser })).records).toHaveLength(20);
  });

  it("fails with the step id when no candidate matches", async () => {
    const flow = fixtureFlow({ tileSelectors: [["#does-not-exist"]] });
    flow.timeout = 1_000;
    await expect(replayFlow(flow, { browser })).rejects.toThrow(StepError);
    await expect(replayFlow(flow, { browser })).rejects.toThrow(/step "click-tile": no selector candidate matched/);
  });

  it("compares records with golden values after applying the flow's transforms", async () => {
    const flow = fixtureFlow({ maxPages: 1 });
    const { records } = await replayFlow(flow, { browser });
    const golden = [{ filing_id: FILINGS[1]!.id, title: ` ${FILINGS[1]!.name} `, filing_date: FILINGS[1]!.date, document_url: FILINGS[1]!.file }];
    expect(compareWithGolden(flow, records, golden, `${site.url}/filings`).ok).toBe(true);
    golden[0]!.title = "Something else";
    expect(compareWithGolden(flow, records, golden, `${site.url}/filings`).mismatches).toEqual([
      { key: FILINGS[1]!.id, field: "title", expected: "Something else", actual: FILINGS[1]!.name },
    ]);
  });

  it("says plainly when the site refuses the page (HTTP error)", async () => {
    const flow = fixtureFlow();
    (flow.strategies[0]!.steps[0] as { url: string }).url = `${site.url}/no-such-page`;
    await expect(replayFlow(flow, { browser })).rejects.toThrow(/step "open": the site answered 404 .*try watching the replay in a visible browser/);
  });

  it("watch mode outlines elements as it goes and still extracts everything", async () => {
    const outlined: string[] = [];
    const { records } = await replayFlow(fixtureFlow({ maxPages: 1 }), {
      browser,
      watch: true,
      headless: true,
      onEvent: (e) => {
        if (e.type === "step") outlined.push(e.stepType);
      },
    });
    expect(records).toHaveLength(10);
    expect(outlined).toContain("click");
  });

  it("stops on the abort signal and keeps the records found so far", async () => {
    const abort = new AbortController();
    const { records } = await replayFlow(fixtureFlow(), {
      browser,
      signal: abort.signal,
      onEvent: (e) => {
        if (e.type === "record" && !abort.signal.aborted) abort.abort();
      },
    });
    expect(records.length).toBeGreaterThanOrEqual(1);
    expect(records.length).toBeLessThan(FILINGS.length);
  });
});
