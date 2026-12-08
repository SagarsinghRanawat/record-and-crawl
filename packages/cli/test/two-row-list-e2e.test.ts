/**
 * sec.gov's "latest filings" table takes two rows per filing: a company row, then the filing row. The person marks two
 * filing rows as the list; the list must then hold the filing rows only, not the company rows between them.
 * Recorded with the real toolbar on the Practice site, compiled, and replayed.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Browser } from "playwright";
import { compileDraft } from "@webcrawler/compiler";
import type { Workflow } from "@webcrawler/dsl";
import { FEED_ROWS, startFixtureSite, TWO_ROW_FILINGS, twoRowIndexPath, type FixtureSite } from "@webcrawler/fixture-site";
import { launchBrowser, replayWorkflow } from "@webcrawler/executor";
import { startRecording } from "@webcrawler/recorder";

let site: FixtureSite;
let dir: string;
let browser: Browser;

interface Recorded {
  status: string;
  list: { itemSelectors: string[][]; count: number };
  workflow: Workflow;
}

async function recordList(path: string, ready: string, cell: string, fields: { cell: string; key: string; attr?: string }[], out: string): Promise<Recorded> {
  const session = await startRecording({ url: `${site.url}${path}`, outDir: join(dir, out), headless: true, openToolbarForTests: true, schema: "custom" });
  const { page } = session;
  await page.locator(ready).first().waitFor();
  await page.locator('button[data-mode="list"]').click();
  await page.locator(cell).nth(0).click();
  await page.locator(cell).nth(1).click();
  await page.locator("#status", { hasText: "List marked" }).waitFor();
  const status = (await page.locator("#status").textContent()) ?? "";
  for (const f of fields) {
    await page.locator(f.cell).nth(0).click();
    await page.locator("#field-key").fill(f.key);
    if (f.attr) await page.locator("#field-attr").selectOption(f.attr);
    await page.locator("#save-field").click();
    await vi.waitFor(async () => expect((await session.current()).annotations.fields.map((x) => x.field)).toContain(f.key));
  }
  const list = (await session.current()).annotations.list as unknown as Recorded["list"];
  await page.locator("#finish").click();
  const { recording } = await session.finished;
  const wf = compileDraft(recording, { country: "GB", sourceName: "Practice site" });
  return { status, list, workflow: wf.workflow as unknown as Workflow };
}

let twoRow: Recorded;
let ordinary: Recorded;

beforeAll(async () => {
  site = await startFixtureSite();
  dir = mkdtempSync(join(tmpdir(), "wc-two-row-"));
  browser = await launchBrowser();
  twoRow = await recordList(
    "/two-row-filings",
    "td.small",
    "tr:has(> td.small) > td:first-child",
    [
      { cell: "tr:has(> td.small) > td:first-child", key: "form" },
      { cell: "tr:has(> td.small) > td:nth-child(2) > a:first-child", key: "html_url", attr: "href" },
      { cell: "tr:has(> td.small) > td.small", key: "description" },
    ],
    "two-row",
  );
  ordinary = await recordList("/filings-feed?start=0", "li.feed-row", "li.feed-row .feed-title", [{ cell: "li.feed-row .feed-title", key: "title" }], "ordinary");
}, 120_000);
afterAll(async () => {
  await browser.close();
  await site.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("a list whose entries are every other row", () => {
  it("tells the person the number of filings, not of rows", () => {
    expect(twoRow.status).toContain(`${TWO_ROW_FILINGS.length} entries found`);
    expect(twoRow.list.count).toBe(TWO_ROW_FILINGS.length);
    expect(twoRow.list.itemSelectors[0]![0]).toMatch(/tr:has\(> td\):has\(> td:nth-of-type\(6\)\)$/);
  });

  it("replays exactly one Item per filing, none built from a company row", async () => {
    const r = await replayWorkflow(twoRow.workflow, { browser });
    expect(r.items).toHaveLength(TWO_ROW_FILINGS.length);
    expect(r.items.map((i) => i.form)).toEqual(TWO_ROW_FILINGS.map((f) => f.form));
    expect(r.items.map((i) => i.html_url)).toEqual(TWO_ROW_FILINGS.map((f) => `${site.url}${twoRowIndexPath(f)}`));
    for (const i of r.items) expect(String(i.html_url)).not.toContain("/company/");
  });
});

describe("an ordinary list", () => {
  it("keeps its plain item selector and Item count", async () => {
    expect(ordinary.list.itemSelectors[0]).toEqual(["#feed > li.feed-row"]);
    expect(ordinary.list.count).toBe(5);
    const r = await replayWorkflow(ordinary.workflow, { browser });
    expect(r.items.map((i) => i.title)).toEqual(FEED_ROWS.slice(0, 5).map((f) => f.title));
  });
});
