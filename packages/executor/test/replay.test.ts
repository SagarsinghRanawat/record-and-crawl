import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { validateWorkflow, type Workflow } from "@webcrawler/dsl";
import { FILINGS, startFixtureSite, type FixtureSite } from "@webcrawler/fixture-site";
import { compareWithGolden, onWorkflowPage, PageClosedError, replayWorkflow, StepError } from "../src/index.js";

/** On Linux, Chrome does not say that a page crashed, so nothing can react to it (issue #61). */
const isCrashReported = process.platform !== "linux";

let site: FixtureSite;

beforeAll(async () => {
  site = await startFixtureSite();
});
afterAll(async () => {
  await site.close();
});

/** Hand-written Workflow for the fixture site (the same shape the draft compiler produces). */
function fixtureWorkflow(overrides: { tileSelectors?: string[][]; maxPages?: number } = {}): Workflow {
  const r = validateWorkflow({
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
  return r.workflow;
}

describe("minimal replay on the fixture site", () => {
  it("walks the tile, paginates and extracts every filing once", async () => {
    const result = await replayWorkflow(fixtureWorkflow(), {});
    expect(result.items.map((r) => r.filing_id)).toEqual(FILINGS.map((f) => f.id));
    expect(result.items[0]).toEqual({
      filing_id: FILINGS[0]!.id,
      title: FILINGS[0]!.name,
      filing_date: FILINGS[0]!.date,
      document_url: `${site.url}${FILINGS[0]!.file}`,
    });
    expect(result.events.filter((e) => e.type === "page").length).toBe(3);
    expect(result.events.some((e) => e.type === "fallback-selector")).toBe(false);
  });

  it("falls back to the next selector candidate and reports it", async () => {
    const workflow = fixtureWorkflow({ tileSelectors: [['[data-testid="renamed-tile"]'], ['aria/Company filings[role="link"]']], maxPages: 1 });
    const result = await replayWorkflow(workflow);
    expect(result.items).toHaveLength(10);
    expect(result.events).toContainEqual({ type: "fallback-selector", id: "click-tile", candidate: 1, selector: ['aria/Company filings[role="link"]'] });
  });

  it("stops at maxItems and respects maxPages", async () => {
    expect((await replayWorkflow(fixtureWorkflow(), { maxItems: 3 })).items).toHaveLength(3);
    expect((await replayWorkflow(fixtureWorkflow({ maxPages: 2 }), {})).items).toHaveLength(20);
  });

  it("fails with the step id when no candidate matches", async () => {
    const workflow = fixtureWorkflow({ tileSelectors: [["#does-not-exist"]] });
    workflow.timeout = 1_000;
    await expect(replayWorkflow(workflow)).rejects.toThrow(StepError);
    await expect(replayWorkflow(workflow)).rejects.toThrow(/step "click-tile": no selector candidate matched/);
  });

  it("compares Items with golden values after applying the Workflow's transforms", async () => {
    const workflow = fixtureWorkflow({ maxPages: 1 });
    const { items } = await replayWorkflow(workflow);
    const golden = [{ filing_id: FILINGS[1]!.id, title: ` ${FILINGS[1]!.name} `, filing_date: FILINGS[1]!.date, document_url: FILINGS[1]!.file }];
    expect(compareWithGolden(workflow, { items, golden, baseUrl: `${site.url}/filings` }).ok).toBe(true);
    golden[0]!.title = "Something else";
    expect(compareWithGolden(workflow, { items, golden, baseUrl: `${site.url}/filings` }).mismatches).toEqual([
      { key: FILINGS[1]!.id, field: "title", expected: "Something else", actual: FILINGS[1]!.name },
    ]);
  });

  it("says plainly when the site refuses the page (HTTP error)", async () => {
    const workflow = fixtureWorkflow();
    (workflow.strategies[0]!.steps[0] as { url: string }).url = `${site.url}/no-such-page`;
    await expect(replayWorkflow(workflow)).rejects.toThrow(/step "open": the site answered 404 .*try watching the replay in a visible browser/);
  });

  it("watch mode outlines elements as it goes and still extracts everything", async () => {
    const outlined: string[] = [];
    const { items } = await replayWorkflow(fixtureWorkflow({ maxPages: 1 }), {
      watch: true,
      headless: true,
      onEvent: (e) => {
        if (e.type === "step") outlined.push(e.stepType);
      },
    });
    expect(items).toHaveLength(10);
    expect(outlined).toContain("click");
  });

  it.runIf(isCrashReported)("says that the page is gone when it crashes, instead of waiting for an answer", async () => {
    const crashing = onWorkflowPage(fixtureWorkflow({ maxPages: 1 }), {}, async (page) => {
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Page.crash");
    });
    await expect(crashing).rejects.toThrow(PageClosedError);
  });

  it.runIf(isCrashReported)("does not end with empty values when the page crashes while it is read", async () => {
    let browser: Browser | undefined;
    const launch = chromium.launch.bind(chromium);
    const launched = vi.spyOn(chromium, "launch").mockImplementation(async (options) => (browser = await launch(options)));
    const crash = async () => {
      const page = browser!.contexts()[0]!.pages()[0]!;
      await (await page.context().newCDPSession(page)).send("Page.crash");
    };
    const workflow = fixtureWorkflow();
    const [ui] = workflow.strategies;
    const heading = { id: "heading", type: "extract" as const, fields: [{ field: "title", selectors: [["h1"]] }] };
    const withoutList: Workflow = { ...workflow, strategies: [{ ...ui!, steps: [...ui!.steps.slice(0, 2), heading] }] };
    try {
      const crashing = replayWorkflow(withoutList, {
        onEvent: (e) => {
          if (e.type === "step" && e.stepType === "click") void crash().catch(() => undefined); // the page is gone
        },
      });
      await expect(crashing).rejects.toThrow(PageClosedError);
    } finally {
      launched.mockRestore();
    }
  });

  it("stops on the abort signal and keeps the items found so far", async () => {
    const abort = new AbortController();
    const { items } = await replayWorkflow(fixtureWorkflow(), {
      signal: abort.signal,
      onEvent: (e) => {
        if (e.type === "item" && !abort.signal.aborted) abort.abort();
      },
    });
    expect(items.length).toBeGreaterThanOrEqual(1);
    expect(items.length).toBeLessThan(FILINGS.length);
  });
});
