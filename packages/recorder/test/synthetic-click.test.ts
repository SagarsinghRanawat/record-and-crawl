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

// Seen on sgx.com: page scripts dispatch plain click events (no mouse position), which used to give NaN offsets,
// fail the bundle and crash the local server.
it("keeps the recording when a page dispatches a click without a position", async () => {
  const session = await startRecording({ url: `${site.url}/markets`, outDir: dir, headless: true });
  await session.page.evaluate(() => {
    document.querySelector("h1")!.dispatchEvent(new Event("click", { bubbles: true }));
    // A page tampering with the overlay's channel directly.
    (window as unknown as { __wcAction: (p: unknown) => void }).__wcAction({
      step: { type: "click", selectors: [["h1"]], offsetX: Number.NaN, offsetY: "x" },
      url: location.href,
    });
  });
  await new Promise((r) => setTimeout(r, 300));
  const { bundle } = await session.stop();
  const clicks = bundle.actions.filter((a) => a.step.type === "click");
  // The synthetic click is kept (offset: the element centre); the tampered step has no fingerprint, so it is dropped.
  expect(clicks).toHaveLength(1);
  for (const c of clicks) {
    const s = c.step as { offsetX: number; offsetY: number };
    expect(Number.isFinite(s.offsetX) && Number.isFinite(s.offsetY)).toBe(true);
  }
});
