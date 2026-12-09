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
  dir = mkdtempSync(join(tmpdir(), "wc-move-"));
});
afterAll(async () => {
  await site.close();
  rmSync(dir, { recursive: true, force: true });
});

// The toolbar sits bottom-right and can cover the page's own controls (often the next-page link).
it("the toolbar can be dragged, sent to another corner and collapsed, and stays put across pages", async () => {
  const session = await startRecording({ url: `${site.url}/markets`, outDir: dir, headless: true, openToolbarForTests: true });
  const { page } = session;
  const panel = page.locator(".panel");
  const box = async () => (await panel.boundingBox())!;

  const before = await box();
  const handle = (await page.locator("#drag .grip").boundingBox())!;
  await page.mouse.move(handle.x + 3, handle.y + 3);
  await page.mouse.down();
  await page.mouse.move(handle.x - 500, handle.y - 300, { steps: 5 });
  await page.mouse.up();
  const dragged = await box();
  expect(dragged.x).toBeLessThan(before.x - 400);
  expect(dragged.y).toBeLessThan(before.y - 200);

  await page.locator("#corner").click(); // bottom-left
  const corner = await box();
  expect(corner.x).toBe(16);

  await page.locator("#collapse").click();
  expect(await page.locator("#finish").isVisible()).toBe(false);
  expect((await box()).height).toBeLessThan(60);
  await page.locator("#collapse").click();
  expect(await page.locator("#finish").isVisible()).toBe(true);

  // The drag is not recorded as a click on the page, and the place is kept after a navigation.
  await page.goto(`${site.url}/markets`);
  await page.locator(".panel").waitFor();
  expect((await box()).x).toBe(16);
  const { recording } = await session.stop();
  expect(recording.actions.filter((a) => a.step.type === "click")).toHaveLength(0);
});
