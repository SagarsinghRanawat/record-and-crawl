/**
 * A next-page control that is an `<input type="button">` whose position shifts from page to page (sec.gov's
 * "latest filings" shape: page 1 has only "Next 5"; later pages have "Previous 5" first). Recorded with the real toolbar
 * on the Practice site, compiled, and replayed: every page is read once and the Replay ends on the last page.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser } from "playwright";
import { compileDraft } from "@webcrawler/compiler";
import type { Workflow } from "@webcrawler/dsl";
import { FEED_ROWS, startFixtureSite, type FixtureSite } from "@webcrawler/fixture-site";
import { launchBrowser, replayWorkflow, type ReplayEvent } from "@webcrawler/executor";
import { startRecording } from "@webcrawler/recorder";

let site: FixtureSite;
let dir: string;
let browser: Browser;
let workflow: Workflow;

beforeAll(async () => {
  site = await startFixtureSite();
  dir = mkdtempSync(join(tmpdir(), "wc-next-button-"));
  browser = await launchBrowser();
  const session = await startRecording({ url: `${site.url}/filings-feed?start=0`, outDir: join(dir, "rec"), headless: true, openToolbarForTests: true, schema: "custom" });
  const { page } = session;
  await page.locator("li.feed-row").first().waitFor();
  await page.locator('button[data-mode="list"]').click();
  await page.locator("li.feed-row .feed-title").nth(0).click();
  await page.locator("li.feed-row .feed-title").nth(1).click();
  await page.locator("li.feed-row .feed-title").nth(0).click();
  await page.locator("#field-key").fill("title");
  await page.locator("#save-field").click();
  await page.locator('button[data-mode="next"]').click();
  await page.locator('input[type="button"]').click({ noWaitAfter: true });
  await page.locator("#finish").click();
  const { recording } = await session.finished;
  workflow = compileDraft(recording, { country: "GB", sourceName: "Practice site" }).workflow as unknown as Workflow;
});
afterAll(async () => {
  await browser.close();
  await site.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("a next-page button that shifts position", () => {
  it("saves what the button says, and pins it by that text before any position", () => {
    const step = workflow.strategies[0]!.steps.find((x) => x.type === "paginate") as unknown as { selectors: string[][]; fingerprint: { text?: string } };
    expect(step.fingerprint.text).toBe("Next 5");
    expect(step.selectors[0]).toEqual(['input[type="button"][value="Next 5"]']);
  });

  it("replays every page exactly once and ends on the last page", async () => {
    const events: ReplayEvent[] = [];
    const r = await replayWorkflow(workflow, { browser, onEvent: (e) => events.push(e) });
    expect(r.items.map((i) => i.title)).toEqual(FEED_ROWS.map((f) => f.title));
    expect(r.ended).toBe("last-page");
    expect(events.filter((e) => e.type === "page")).toHaveLength(3);
  });
});
