import { afterEach, describe, expect, it } from "vitest";
import { launchBrowser } from "../src/index.js";

const saved = { ...process.env };
afterEach(() => {
  process.env = { ...saved };
});

describe("browser launch settings", () => {
  it("WEBCRAWLER_BROWSER_CHANNEL is the only browser tried when set", async () => {
    process.env.WEBCRAWLER_BROWSER_CHANNEL = "no-such-browser";
    const err = await launchBrowser().then(() => undefined, (e: Error) => e);
    expect(err?.message).toMatch(/^No usable Chromium-based browser\.\nno-such-browser: /);
    expect(err?.message).not.toMatch(/^chrome:/m);
  });

  it("reports an invalid snapshot limit before launching", async () => {
    process.env.WEBCRAWLER_SNAPSHOT_MAX_MB = "lots";
    await expect(launchBrowser()).rejects.toThrow('WEBCRAWLER_SNAPSHOT_MAX_MB must be a number of megabytes above 0, such as 2; got "lots"');
  });
});
