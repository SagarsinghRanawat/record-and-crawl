import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { startFixtureSite, type FixtureSite } from "@webcrawler/fixture-site";
import { startRecording } from "../src/index.js";

let site: FixtureSite;
let dir: string;
beforeAll(async () => {
  site = await startFixtureSite();
  dir = mkdtempSync(join(tmpdir(), "wc-closed-"));
});
afterAll(async () => {
  await site.close();
  rmSync(dir, { recursive: true, force: true });
});

// The website being recorded runs its own scripts beside the toolbar. In a real Recording they must not be able to
// find the toolbar's buttons, let alone press Finish.
it("hides the toolbar from page scripts during a real Recording", async () => {
  const session = await startRecording({ url: `${site.url}/markets`, outDir: join(dir, "real"), headless: true });
  const { page } = session;
  await page.getByTestId("filings-tile").waitFor();
  const seen = await page.evaluate(() => {
    const hosts = Array.from(document.querySelectorAll("body > *, html > *")).filter((el) => el.shadowRoot);
    const buttons = Array.from(document.querySelectorAll("button")).map((b) => b.id || b.textContent);
    return { openRoots: hosts.length, buttons };
  });
  expect(seen.openRoots).toBe(0);
  expect(seen.buttons).not.toContain("finish");
  // Nothing a script (or a test without the test option) can see answers to the toolbar's Finish button.
  expect(await page.locator("#finish").count()).toBe(0);

  let finished = false;
  void session.finished.then(() => (finished = true));
  await page.waitForTimeout(200);
  expect(finished).toBe(false);
  const { recording } = await session.stop();
  expect(recording.status).toBe("aborted");
});

it("lets tests drive the toolbar when started with the test option", async () => {
  const session = await startRecording({ url: `${site.url}/markets`, outDir: join(dir, "test"), headless: true, openToolbarForTests: true });
  const { page } = session;
  await page.getByTestId("filings-tile").waitFor();
  await expect(page.locator("#finish").count()).resolves.toBe(1);
  await session.stop();
});

it("shows page text and attribute values that look like HTML as plain text", async () => {
  const session = await startRecording({ url: `${site.url}/markup`, outDir: join(dir, "markup"), headless: true, openToolbarForTests: true });
  const { page } = session;
  await page.locator('button[data-mode="field"]').click();
  await page.locator("#note").click();
  const option = page.locator('#field-attr option[value="data-note"]');
  await expect(option.textContent()).resolves.toBe('data-note = <b>x</b> &amp; "q"');
  await page.locator("#field-key").fill("note");
  await page.locator("#save-field").click();
  await expect(page.locator("#marks td").filter({ hasText: "Price" }).first().textContent()).resolves.toBe(
    "Price <img src=x> &amp; more (same for all)",
  );
  await session.stop();
});
