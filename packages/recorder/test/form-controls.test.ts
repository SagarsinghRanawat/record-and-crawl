import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { startFixtureSite } from "@webcrawler/fixture-site";
import { startRecording } from "../src/index.js";

// Shaped like sgx.com's filter form: a label wrapping its input that opens a picker on click, and a dropdown whose
// options carry a "--highlighted" state class.
const PAGE = `<!doctype html><html><body style="font:16px sans-serif;padding:40px">
<label id="from">From <input id="from-input"></label>
<div id="picker" style="display:none;margin-top:30px"><button class="day day--today">8</button></div>
<div style="margin-top:60px"><button id="size">20 per page</button>
<div id="options" style="display:none">
  <div class="opt opt--highlighted"><label>20</label></div><div class="opt"><label>50</label></div><div class="opt"><label>100</label></div>
</div></div>
<script>
  document.getElementById("from-input").addEventListener("click", () => setTimeout(() => (document.getElementById("picker").style.display = "block"), 50));
  document.getElementById("size").addEventListener("click", () => (document.getElementById("options").style.display = "block"));
  document.querySelectorAll(".opt").forEach((o) => o.addEventListener("mouseenter", () => {
    document.querySelectorAll(".opt").forEach((x) => x.classList.remove("opt--highlighted"));
    o.classList.add("opt--highlighted");
  }));
</script></body></html>`;

let server: Server;
let url: string;
let dir: string;
beforeAll(async () => {
  server = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/html" });
    res.end(PAGE);
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  dir = mkdtempSync(join(tmpdir(), "wc-form-"));
});
afterAll(async () => {
  await new Promise((r) => server.close(r));
  rmSync(dir, { recursive: true, force: true });
});

it("records one click per click on a label, no hover for what a click opened, and no state classes in selectors", async () => {
  const session = await startRecording({ url, outDir: dir, headless: true });
  const { page } = session;
  await page.locator("#from").waitFor();
  await page.mouse.move(5, 5);
  await page.waitForTimeout(200);
  // Click the label text: the browser then clicks the input too. The picker opens a moment later.
  const label = (await page.locator("#from").boundingBox())!;
  await page.mouse.click(label.x + 10, label.y + label.height / 2);
  await page.waitForTimeout(300);
  // Move down across the label to the picker and pick the day.
  await page.mouse.move(label.x + 12, label.y + label.height / 2 + 2, { steps: 3 });
  await page.waitForTimeout(200);
  await page.locator(".day").click();
  await page.locator("#size").click();
  await page.locator(".opt").nth(2).hover();
  await page.waitForTimeout(200);
  await page.locator(".opt").nth(2).locator("label").click();
  const { recording } = await session.stop();

  const steps = recording.actions.map((a) => a.step);
  expect(steps.map((s) => s.type)).toEqual(["navigate", "click", "click", "click", "click"]);
  const selectors = steps.slice(1).map((s) => ("selectors" in s ? s.selectors.flat().join(" ") : ""));
  expect(selectors[0]).toMatch(/#from/);
  expect(selectors[3]).not.toMatch(/highlighted/);
});

/** On a Mac the open list is a menu of the system's own, which Playwright's keys do not reach: there the letter chooses. */
const CHOOSE_MEETINGS = process.platform === "darwin" ? ["m"] : ["Alt+ArrowDown", "ArrowDown", "Enter"];

it("records a drop-down as the chosen value, and Enter in a search box once", async () => {
  const site = await startFixtureSite();
  const outDir = mkdtempSync(join(tmpdir(), "wc-form-enter-"));
  try {
    const session = await startRecording({ url: `${site.url}/search-notices`, outDir, headless: true });
    const { page } = session;
    await page.getByRole("button", { name: "Accept" }).click();
    await page.getByLabel("Type").focus();
    for (const key of CHOOSE_MEETINGS) await page.keyboard.press(key);
    await page.getByLabel("Words").click();
    await page.keyboard.type("general");
    await page.keyboard.press("Enter");
    await page.waitForURL(/q=general/);
    const { recording } = await session.stop();
    expect(recording.actions.map((a) => a.step.type)).toEqual(["navigate", "click", "change", "click", "change", "keyDown", "keyUp"]);
  } finally {
    await site.close();
    rmSync(outDir, { recursive: true, force: true });
  }
});
