/**
 * Drives the guided tutorial through all three lessons the way a learner would, including the typical mistakes, and
 * checks that each mistake is refused with the right explanation and that every lesson ends with a passing replay.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Locator, Page } from "playwright";
import { FILINGS, startFixtureSite, type FixtureSite } from "@webcrawler/fixture-site";
import { checkRecording } from "@webcrawler/cli";
import { startTutorial, type TutorialHandle } from "../src/index.js";

let site: FixtureSite;
let dir: string;
let t: TutorialHandle;
let page: Page;

async function until(cond: () => boolean | Promise<boolean>, what: string, timeoutMs = 20_000) {
  const end = Date.now() + timeoutMs;
  while (!(await cond())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what} (at ${JSON.stringify(t.position())})`);
    await new Promise((r) => setTimeout(r, 50));
  }
}
const at = (lesson: string, step: string) => until(() => t.position().lesson === lesson && t.position().step === step, `${lesson}/${step}`);
const feedback = async (re: RegExp) => {
  let last = "";
  await until(async () => re.test((last = (await page.locator("#coach-feedback").textContent()) ?? "")), `feedback ${re}`).catch((e: Error) => {
    throw new Error(`${e.message}; feedback was: ${last}`);
  });
};

async function markField(target: Locator, field: string, attribute: string, position?: { x: number; y: number }) {
  await target.click(position ? { position } : {});
  await page.locator("#field-name").selectOption(field);
  await page.locator("#field-attr").selectOption(attribute);
  await page.locator("#save-field").click();
}

beforeAll(async () => {
  site = await startFixtureSite({ tileDelayMs: 100, apiDelayMs: 0 });
  dir = mkdtempSync(join(tmpdir(), "wc-tutorial-"));
  t = await startTutorial({ siteUrl: site.url, outDir: dir, headless: true, check: checkRecording, openToolbarForTests: true });
  page = t.page;
});
afterAll(async () => {
  await site.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("recorder tutorial", () => {
  it("lesson 1 (cards): walk, list, fields, next, replay", async () => {
    await at("cards", "walk");
    await page.locator("#coach-text").getByText("Company filings").waitFor();

    // A stray click is explained, then the tile leads to the list.
    await page.locator("h1").click();
    await feedback(/plain text/);
    await page.locator('[data-testid="filings-tile"]').click();
    await at("cards", "list");
    await feedback(/reached the list/);

    const items = page.locator("li.filing");
    await items.first().waitFor();
    await page.locator('button[data-mode="list"]').click();
    // Two values of the SAME card: refused.
    await items.nth(0).locator("time").click();
    await items.nth(0).locator(".company").click();
    await feedback(/same filing/);
    expect(t.position().step).toBe("list");
    // Same value in two different cards: accepted, every card outlined.
    await items.nth(0).locator("time").click();
    await items.nth(1).locator("time").click();
    await at("cards", "field");
    await feedback(/Found 10 filings/);
    await until(async () => (await page.locator("#outlines .ol").count()) === 10, "10 outlines");
    expect(await page.locator("#outlines .ol.marked").count()).toBe(2);

    // Title saved with "Value from: href" (the default for links): refused with a hint.
    const first = items.nth(0);
    await markField(first.locator("a.title"), "title", "href");
    await feedback(/document link, not the title\. Set “Value from” to “text”/);
    await markField(first.locator("a.title"), "title", "");
    await feedback(new RegExp(`box 1 “${FILINGS[0]!.name}” · box 2 “${FILINGS[1]!.name}”`));
    await markField(first.locator("a.title"), "document_url", "href");
    await feedback(/its href is the document/);
    // Wrong field name for the date: refused, names the right one.
    await markField(first.locator("time"), "title", "datetime");
    await feedback(/This is the date: choose “filing_date”/);
    await markField(first.locator("time"), "filing_date", "datetime");
    await markField(first.locator(".company"), "company_name", "");
    await at("cards", "next");
    expect(await page.locator("#status").textContent()).toMatch(/Row 1: .* · Row 2: /);

    await page.locator('button[data-mode="next"]').click();
    await page.locator("a.next").click();
    await at("cards", "finish");
    await page.locator("#finish").click();
    await at("cards", "result");
    await feedback(/All 25 filings/);
    expect(await page.locator("#coach-extra tr").count()).toBe(6); // header + 5 rows
    await page.locator('[data-coach="next-lesson"]').click();
  });

  it("lesson 2 (table): rows vs cells, PDF link, page numbers vs Next", async () => {
    await at("table", "list");
    const rows = page.locator("#fhTable tr:has(td)");
    await rows.first().waitFor();

    // A Record-mode click is explained (it becomes part of the route).
    await page.locator("#filter-panel h2").click();
    await feedback(/recorded as part of the route/);

    await page.locator('button[data-mode="list"]').click();
    await rows.nth(0).locator("td").nth(0).click();
    await rows.nth(0).locator("td").nth(2).click();
    await feedback(/same filing/);
    await rows.nth(0).locator("td").nth(0).click();
    await rows.nth(1).locator("td").nth(0).click();
    await feedback(/Found 25 filings/);

    await markField(rows.nth(0).locator("td").nth(0), "filing_date", "");
    // Only the bold part of the description: refused with the hint.
    await markField(rows.nth(0).locator("td").nth(2).locator("strong"), "title", "");
    await feedback(/whole description cell/);
    const cell = rows.nth(0).locator("td").nth(2);
    const box = (await cell.boundingBox())!;
    await markField(cell, "title", "", { x: box.width - 3, y: box.height - 3 });
    await markField(rows.nth(0).locator("a.download"), "document_url", "href");
    await at("table", "next");

    await page.locator('button[data-mode="next"]').click();
    await page.locator("#pageNo2").click(); // refused in the overlay itself
    expect(await page.locator("#status").textContent()).toMatch(/page number/);
    await page.locator("#filter-panel h2").click();
    await feedback(/not the Next control/);
    await page.locator("#next-page").click();
    await at("table", "finish");
    await page.locator("#finish").click();
    await at("table", "result");
    await feedback(/All 60 filings/);
    await page.locator('[data-coach="next-lesson"]').click();
  });

  it("lesson 3 (one page): restart, out-of-order mark, no next page, finish", async () => {
    await at("one-page", "list");
    await page.locator('[data-coach="retry"]').click();
    await feedback(/Lesson restarted/);

    const cards = page.locator("article.notice");
    await page.locator('button[data-mode="next"]').click();
    await page.locator("h1").click();
    await feedback(/Not yet/);

    await page.locator('button[data-mode="list"]').click();
    await cards.nth(0).locator("h3").click();
    await cards.nth(1).locator("h3").click();
    await feedback(/Found 6 notices/);
    await markField(cards.nth(0).locator("h3"), "title", "");
    // The whole "Published …" line instead of the date.
    await markField(cards.nth(0).locator("p.meta"), "filing_date", "", { x: 5, y: 5 });
    await feedback(/not the whole “Published …” line/);
    await markField(cards.nth(0).locator("time"), "filing_date", "datetime");
    await markField(cards.nth(0).locator("a.download"), "document_url", "href");
    await at("one-page", "next");

    // Marking something as "next" on a one-page list is refused; the panel button is the answer.
    await page.locator('button[data-mode="next"]').click();
    await page.locator("footer p").click();
    await feedback(/only one page/);
    await page.locator('[data-coach="no-next"]').click();
    await at("one-page", "finish");
    await page.locator("#finish").click();
    await at("one-page", "result");
    await feedback(/All 6 notices/);
    await page.locator('[data-coach="finish-tutorial"]').click();
    const summary = await t.done;
    expect(summary.completed).toEqual(["cards", "table", "one-page"]);
  });
});
