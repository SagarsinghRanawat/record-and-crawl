/**
 * Drives a recording session on the fixture site the way a user would: click through, then annotate with the toolbar.
 * Shared by the recorder test and the end-to-end test.
 */
import type { Page } from "playwright";

async function markField(page: Page, target: ReturnType<Page["locator"]>, field: string, attribute: string, opts: { parent?: number; extraKey?: string } = {}) {
  await target.click();
  for (let i = 0; i < (opts.parent ?? 0); i++) await page.locator("#parent").click();
  await page.locator("#field-name").selectOption(opts.extraKey ? "__extra" : field);
  if (opts.extraKey) await page.locator("#extra-name").fill(opts.extraKey);
  await page.locator("#field-attr").selectOption(attribute);
  await page.locator("#save-field").click();
}

export async function driveFixtureRecording(page: Page): Promise<void> {
  // 1. Navigate like a user: the tile appears after a delay, then the list loads from the API.
  await page.locator('[data-testid="filings-tile"]').click();
  await page.locator("li.filing").first().waitFor();

  // 2. Mark two list items.
  await page.locator('button[data-mode="list"]').click();
  const items = page.locator("li.filing");
  await items.nth(0).locator(".company").click();
  await items.nth(1).locator(".company").click();

  // 3. Mark fields inside the first item (field mode is switched on automatically).
  const first = items.nth(0);
  await markField(page, first.locator("a.title"), "title", "");
  await markField(page, first.locator("a.title"), "document_url", "href");
  await markField(page, first.locator("time"), "filing_date", "datetime");
  await markField(page, first.locator(".company"), "company_name", "");
  await markField(page, first.locator(".badge"), "", "", { extraKey: "category" });
  await markField(page, first.locator("a.title"), "filing_id", "data-filing-id", { parent: 1 });

  // 4. Mark the next-page control, choose the dedupe key, finish.
  await page.locator('button[data-mode="next"]').click();
  await page.locator("a.next").click();
  await page.locator("#dedupe").selectOption("filing_id");
  await page.locator("#finish").click();
}

/**
 * Replays a real user's first session on a registry-style filing history table, including their mistakes
 * (2026-12-08 Companies House test): stray clicks, two cells of ONE row marked as "list items", the PDF field marked
 * on the table cell instead of the link, a page number clicked when marking "next", dedupe key left on its default.
 */
export async function driveRegistryRecording(page: Page): Promise<void> {
  const rows = page.locator("#fhTable tr:has(td)");
  await rows.first().waitFor();

  // Stray clicks on non-interactive things, before any annotation.
  await page.locator("#filter-panel h2").click();
  await rows.nth(0).locator("td").nth(2).locator("strong").click();

  // List: date cell and description cell of the SAME row.
  await page.locator('button[data-mode="list"]').click();
  await rows.nth(0).locator("td").nth(0).click();
  await rows.nth(0).locator("td").nth(2).click();

  // Fields in the first row.
  await markField(page, rows.nth(0).locator("td").nth(0), "filing_date", "");
  await markField(page, rows.nth(0).locator("td").nth(2), "title", "");
  // The PDF cell, clicked away from the link itself, value left as "text".
  const pdfCell = rows.nth(0).locator("td").nth(3);
  const box = (await pdfCell.boundingBox())!;
  await pdfCell.click({ position: { x: box.width - 4, y: box.height - 4 } });
  await page.locator("#field-name").selectOption("document_url");
  await page.locator("#field-attr").selectOption("");
  await page.locator("#save-field").click();

  // Next page: a page number first (should be refused), then the real Next link (clicking its inner text span).
  await page.locator('button[data-mode="next"]').click();
  await page.locator("#pageNo2").click();
  await page.locator("#next-page .govuk-pagination__link-title").click();

  await page.locator("#finish").click();
}
