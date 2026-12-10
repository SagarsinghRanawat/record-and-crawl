import { expect, it } from "vitest";
import { launchBrowser } from "../src/browser.js";

// Playwright turns Chrome's sandbox off unless asked; Chrome then shows "unsupported command-line flag: --no-sandbox"
// in a visible window, and a page that escapes the renderer is not contained. Chrome cannot sandbox as root on Linux
// (the Docker image), so only there it stays off.
const rootOnLinux = process.platform === "linux" && process.getuid?.() === 0;

it.skipIf(rootOnLinux)("launches Chrome with its sandbox on", async () => {
  const browser = await launchBrowser({ headless: true });
  try {
    const page = await (await browser.newContext()).newPage();
    await page.goto("chrome://version");
    expect(await page.locator("#command_line").innerText()).not.toContain("--no-sandbox");
  } finally {
    await browser.close();
  }
});
