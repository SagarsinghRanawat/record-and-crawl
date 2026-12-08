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
  dir = mkdtempSync(join(tmpdir(), "wc-synth-"));
});
afterAll(async () => {
  await site.close();
  rmSync(dir, { recursive: true, force: true });
});

// Seen on sgx.com: page scripts fire their own clicks (a second click on the menu link, with no position) and
// change events (dropdowns set on load). Those are not the person's actions: replaying them fails.
it("records only what the person did, not events the page fires itself", async () => {
  const session = await startRecording({ url: `${site.url}/markets`, outDir: dir, headless: true });
  const { page } = session;
  await page.getByTestId("filings-tile").waitFor();
  await page.evaluate(() => {
    document.querySelector("h1")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    const input = document.createElement("input");
    document.body.appendChild(input);
    input.value = "set by script";
    input.dispatchEvent(new Event("change", { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    // A page tampering with the overlay's channel directly: a malformed step is dropped, not fatal.
    (window as unknown as { __wcAction: (p: unknown) => void }).__wcAction({
      step: { type: "click", selectors: [["h1"]], offsetX: Number.NaN, offsetY: "x" },
      url: location.href,
    });
  });
  await page.getByTestId("filings-tile").click(); // a real click
  await page.waitForURL(/\/filings/);
  const { bundle } = await session.stop();
  expect(bundle.actions.map((a) => a.step.type)).toEqual(["navigate", "click"]);
  expect(bundle.actions[1]!.label).toBe("Company filings");
});
