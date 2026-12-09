/**
 * The next-page control is found by what it says, not only by where it is. On the Practice site's /filings-feed the
 * same position holds "Next 5" on page 1 and "Previous 5" on the pages after it (the sec.gov shape).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser } from "playwright";
import { validateWorkflow, type Workflow } from "@webcrawler/dsl";
import { FEED_ROWS, startFixtureSite, type FixtureSite } from "@webcrawler/fixture-site";
import { launchBrowser, replayWorkflow, type ReplayEvent } from "../src/index.js";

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

function feedWorkflow(next: { selectors: string[][]; fingerprint?: Record<string, unknown> }, maxPages = 10): Workflow {
  const r = validateWorkflow({
    flowFormat: "webcrawler.flow/v1",
    flowId: "feed",
    version: 1,
    title: "Feed",
    source: { country: "ZZ", name: "Feed", url: site.url },
    target: { schema: "custom", fields: [{ name: "title", type: "string" }] },
    timeout: 2000,
    strategies: [
      {
        id: "ui",
        kind: "ui",
        steps: [
          { id: "open", type: "navigate", url: `${site.url}/filings-feed?start=0` },
          {
            id: "pages",
            type: "paginate",
            strategy: "nextButton",
            ...next,
            maxPages,
            steps: [{ id: "each", type: "forEach", as: "item", itemSelectors: [["li.feed-row"]], steps: [{ id: "read", type: "extract", scope: "item", fields: [{ field: "title", selectors: [[".feed-title"]] }] }] }],
          },
        ],
      },
    ],
  });
  if (!r.ok) throw new Error(JSON.stringify(r.issues));
  return r.workflow;
}

const POSITIONAL = [["div:nth-of-type(1) > form > input"], ["xpath//html/body/form/input"]];
const titles = (r: { items: Record<string, unknown>[] }) => r.items.map((i) => i.title);

describe("a next-page control that moves", () => {
  it("an older Workflow with only a position stops instead of going back to a page it has read", async () => {
    const events: ReplayEvent[] = [];
    const r = await replayWorkflow(feedWorkflow({ selectors: POSITIONAL, fingerprint: { tag: "input", attributes: { type: "button" } } }), { browser, onEvent: (e) => events.push(e) });
    expect(titles(r)).toEqual(FEED_ROWS.slice(0, 10).map((f) => f.title)); // pages 1 and 2, each once
    expect(r.ended).toBe("last-page");
    expect(events.filter((e) => e.type === "page")).toHaveLength(2);
    expect(events.find((e) => e.type === "end")).toMatchObject({ reason: expect.stringMatching(/already read/) });
  });

  it("a fingerprint with the control's text skips a different control in the same position", async () => {
    const r = await replayWorkflow(feedWorkflow({ selectors: POSITIONAL, fingerprint: { tag: "input", text: "Next 5", attributes: { type: "button" } } }), { browser });
    expect(titles(r)).toEqual(FEED_ROWS.map((f) => f.title));
    expect(r.ended).toBe("last-page");
  });

  it("with the text given, a page where only the other control exists ends with no next-page control", async () => {
    const events: ReplayEvent[] = [];
    const r = await replayWorkflow(feedWorkflow({ selectors: POSITIONAL, fingerprint: { tag: "input", text: "Next 5", attributes: { type: "button" } } }), { browser, onEvent: (e) => events.push(e) });
    expect(events.find((e) => e.type === "end")).toMatchObject({ page: 3, reason: "no next-page control on this page" });
    expect(r.ended).toBe("last-page");
  });
});
