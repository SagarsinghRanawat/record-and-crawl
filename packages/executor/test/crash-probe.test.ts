/** Temporary: says which part of a crash does not answer on Linux. Removed with the fix. */
import { chromium, type Page } from "playwright";
import { startFixtureSite } from "@webcrawler/fixture-site";
import { expect, it } from "vitest";
import { browserChannel, CHROME_SANDBOX } from "../src/browser.js";

const HOW = {
  command: async (page: Page) => (await page.context().newCDPSession(page)).send("Page.crash"),
  address: (page: Page) => page.goto("chrome://crash"),
};

it.each([
  ["command", true],
  ["address", true],
  ["command", false],
  ["address", false],
] as const)("crash by %s, page closed first: %s", { timeout: 90_000 }, async (how, closesPage) => {
  const site = await startFixtureSite();
  const lines: string[] = [];
  const started = Date.now();
  const note = (what: string) => lines.push(`${Date.now() - started} ms: ${what}`);
  const settles = async (what: string, promise: Promise<unknown>) => {
    const late = new Promise((r) => setTimeout(() => r("NO ANSWER in 12 s"), 12_000));
    const answer = promise.then(() => "done", (e: unknown) => `threw ${String(e).split("\n")[0]}`);
    note(`${what}: ${String(await Promise.race([answer, late]))}`);
  };
  const browser = await chromium.launch({ headless: true, channel: browserChannel(), chromiumSandbox: CHROME_SANDBOX });
  const page = await browser.newPage();
  page.on("crash", () => note("crash event"));
  page.on("close", () => note("close event"));
  await page.goto(`${site.url}/notices`);
  note(`open in ${browser.version()}`);
  await settles("crash", HOW[how](page));
  await settles("title after it", page.title());
  if (closesPage) await settles("page.close", page.close());
  await settles("browser.close", browser.close());
  await site.close();
  expect.fail(`PROBE ${how} ${closesPage}\n${lines.join("\n")}`);
});
