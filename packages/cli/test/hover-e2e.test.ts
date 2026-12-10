import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { Page } from "playwright";
import { startFixtureSite, type FixtureSite } from "@webcrawler/fixture-site";
import { compileDraft } from "@webcrawler/compiler";
import { startRecording } from "@webcrawler/recorder";
import { validateWorkflow } from "@webcrawler/dsl";
import { launchBrowser, replayWorkflow } from "@webcrawler/executor";

let site: FixtureSite;
let dir: string;
beforeAll(async () => {
  site = await startFixtureSite();
  dir = mkdtempSync(join(tmpdir(), "wc-hover-"));
});
afterAll(async () => {
  await site.close();
  rmSync(dir, { recursive: true, force: true });
});

/** Moves the pointer like a person: to a point, then rests there. */
async function restAt(page: Page, x: number, y: number) {
  await page.mouse.move(x, y, { steps: 4 });
  await page.waitForTimeout(250);
}
const centre = async (page: Page, selector: string) => {
  const b = (await page.locator(selector).boundingBox())!;
  return [b.x + b.width / 2, b.y + b.height / 2] as const;
};

// The practice site's "Publications" menu opens on hover only (CSS :hover).
it("records the hover that opened a menu, just before the click in it", async () => {
  const session = await startRecording({ url: `${site.url}/markets`, outDir: join(dir, "menu"), headless: true });
  const { page } = session;
  await page.getByTestId("filings-tile").waitFor();
  await restAt(page, 600, 400);
  await restAt(page, ...(await centre(page, ".menu button")));
  await page.getByTestId("notices-link").click();
  await page.waitForURL(/\/notices/);
  const { recording } = await session.stop();

  const types = recording.actions.map((a) => a.step.type);
  expect(types).toEqual(["navigate", "hover", "click"]);
  expect(recording.actions[1]!.step).toMatchObject({ fingerprint: { tag: "button" } });

  // The draft Workflow waits for the menu button, hovers it, then waits for the link and clicks it.
  const steps = (compileDraft(recording, { country: "ZZ", sourceName: "t" }).workflow.strategies as { steps: { type: string }[] }[])[0]!.steps;
  expect(steps.map((s) => s.type).slice(1, 6)).toEqual(["navigate", "waitForElement", "hover", "waitForElement", "click"]);

  // Replaying those steps gets through the menu (without the hover the link stays hidden and the wait times out).
  const parsed = validateWorkflow({
    flowFormat: "webcrawler.flow/v1",
    flowId: "hover-menu",
    version: 1,
    title: "Hover menu",
    source: { country: "ZZ", name: "Practice", url: `${site.url}/markets` },
    target: { schema: "custom", fields: [{ name: "heading", type: "string" }] },
    timeout: 5000,
    strategies: [{ id: "ui", kind: "ui", steps: [...steps, { id: "read", type: "extract", fields: [{ field: "heading", selectors: [["h1"]] }] }] }],
  });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
  const browser = await launchBrowser();
  try {
    const { items } = await replayWorkflow(parsed.workflow, { browser });
    expect(items).toEqual([{ heading: "Notices" }]);
    const noHover = { ...parsed.workflow, strategies: [{ ...parsed.workflow.strategies[0]!, steps: parsed.workflow.strategies[0]!.steps.filter((s) => s.type !== "hover") }] };
    await expect(replayWorkflow(noHover, { browser })).rejects.toThrow(/wait-/);
  } finally {
    await browser.close();
  }
});

// The practice site's "Data" menu builds its links only while the pointer is on it, and its button does not say it
// opens a popup (sgx.com's header menu works this way).
it("records the hover that built a menu's links, when the hovered control and the link are in the same menu", async () => {
  const session = await startRecording({ url: `${site.url}/markets`, outDir: join(dir, "built"), headless: true });
  const { page } = session;
  await page.getByTestId("filings-tile").waitFor();
  await restAt(page, 600, 400);
  await restAt(page, ...(await centre(page, "[data-testid=data-menu]"))); // at rest on the button: no links yet
  await page.getByTestId("data-link").waitFor();
  await restAt(page, ...(await centre(page, "[data-testid=data-link]")));
  await page.getByTestId("data-link").click();
  await page.waitForURL(/\/two-row-filings/);
  const { recording } = await session.stop();

  expect(recording.actions.map((a) => a.step.type)).toEqual(["navigate", "hover", "click"]);
  expect(recording.actions[1]!.step).toMatchObject({ fingerprint: { tag: "button", text: "Data ▾" } });

  const steps = (compileDraft(recording, { country: "ZZ", sourceName: "t" }).workflow.strategies as { steps: { type: string }[] }[])[0]!.steps;
  const parsed = validateWorkflow({
    flowFormat: "webcrawler.flow/v1",
    flowId: "built-menu",
    version: 1,
    title: "Built menu",
    source: { country: "ZZ", name: "Practice", url: `${site.url}/markets` },
    target: { schema: "custom", fields: [{ name: "heading", type: "string" }] },
    timeout: 5000,
    strategies: [{ id: "ui", kind: "ui", steps: [...steps, { id: "read", type: "extract", fields: [{ field: "heading", selectors: [["h1"]] }] }] }],
  });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
  const { items } = await replayWorkflow(parsed.workflow);
  expect(items).toHaveLength(1);
});

it("does not credit a menu hover for a link that appeared later outside that menu", async () => {
  const slow = await startFixtureSite({ tileDelayMs: 1500 });
  try {
    const session = await startRecording({ url: `${slow.url}/markets`, outDir: join(dir, "late"), headless: true });
    const { page } = session;
    await page.getByTestId("indices-tile").waitFor();
    await restAt(page, 600, 400); // the last rest before the "Company filings" tile appears
    await page.getByTestId("filings-tile").waitFor();
    // The pointer then crosses a nav link, which was visible at that rest, on its way to the new tile.
    await restAt(page, ...(await centre(page, "nav a[href='/markets']")));
    await restAt(page, ...(await centre(page, "[data-testid=filings-tile]")));
    await page.getByTestId("filings-tile").click();
    await page.waitForURL(/\/filings/);
    const { recording } = await session.stop();
    expect(recording.actions.map((a) => a.step.type)).toEqual(["navigate", "click"]);
  } finally {
    await slow.close();
  }
});

it("does not record hovers for a click on something that was visible all along", async () => {
  const session = await startRecording({ url: `${site.url}/markets`, outDir: join(dir, "plain"), headless: true });
  const { page } = session;
  await page.getByTestId("filings-tile").waitFor();
  await restAt(page, ...(await centre(page, ".menu button"))); // opens the menu, but the click is elsewhere
  await restAt(page, ...(await centre(page, "nav a[href='/markets']")));
  await restAt(page, 600, 400);
  await page.getByTestId("filings-tile").click();
  await page.waitForURL(/\/filings/);
  const { recording } = await session.stop();
  expect(recording.actions.map((a) => a.step.type)).toEqual(["navigate", "click"]);
});
