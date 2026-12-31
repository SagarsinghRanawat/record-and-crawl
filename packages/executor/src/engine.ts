/**
 * The engine every Replay runs on: Crawlee's PlaywrightCrawler launches and owns the browser, and hands one page to the
 * step interpreter (replay.ts), which runs the Workflow JSON step by step on it. The Unattended test, scheduled Replays
 * and the Watch replay a person follows all go through here; only a Recording (a person at a live browser) uses
 * launchBrowser directly.
 *
 * Crawlee's defaults stand, including its disguise of a hidden browser (a browser fingerprint, or a fixed desktop
 * User-Agent instead of "HeadlessChrome", and no automation flag). A Workflow's own User-Agent, when set, wins.
 * What is set here, and why:
 * - `skipNavigation`: Crawlee opens no page itself; the Workflow's own navigate step does, so the JSON is the only script.
 * - Errors are caught inside the handler: Crawlee never retries a Workflow behind the caller's back.
 * - A fresh incognito context per Replay (no stray about:blank tab from a persistent profile), with the Request
 *   identity's extra headers on it; Chrome's sandbox on (CHROME_SANDBOX); nothing is stored on disk.
 * - Memory and CPU are not measured. Crawlee does it to decide how many pages to open at once, and a Replay has one. On
 *   Windows it lists every process through PowerShell first, which held each Replay up for seconds, or a minute.
 */
import { ConcurrencySystem, Configuration, PlaywrightCrawler, type ConcurrencySystemOptions, log, playwrightBrowserPool } from "crawlee";
import { chromium, type Page } from "playwright";
import type { RequestIdentity } from "@webcrawler/dsl";
import { browserChannel, CHROME_SANDBOX } from "./browser.js";

export interface EngineOptions {
  headless: boolean;
  channel?: string;
  slowMo?: number;
  identity?: RequestIdentity;
  /** Closes the page, whatever is being done on it: that then fails at once. */
  signal?: AbortSignal | undefined;
}

/** A Replay may take hours (many pages, polite gaps); Crawlee's own limit is 60 s. */
const HANDLER_TIMEOUT_SECS = 24 * 3600;

function enginePool(opts: EngineOptions, configuration: Configuration) {
  const channel = opts.channel ?? browserChannel();
  return playwrightBrowserPool({
    configuration,
    headless: opts.headless,
    maxOpenPagesPerBrowser: 1,
    launchContext: {
      launcher: chromium,
      useIncognitoPages: true,
      ...(opts.identity?.userAgent ? { userAgent: opts.identity.userAgent } : {}),
      launchOptions: {
        chromiumSandbox: CHROME_SANDBOX,
        channel, // always named, so a hidden "chromium" is the full browser, not the headless shell
        ...(opts.slowMo ? { slowMo: opts.slowMo } : {}),
      },
    },
  });
}

class OnePageCrawler extends PlaywrightCrawler {
  protected override createDefaultConcurrencySystem(options: ConcurrencySystemOptions): ConcurrencySystem {
    return super.createDefaultConcurrencySystem({ ...options, maxConcurrency: 1, loadSignals: { memory: false, cpu: false } });
  }
}

function engineCrawler(
  pool: { configuration: Configuration; browserPool: ReturnType<typeof enginePool> },
  run: (page: Page) => Promise<void>,
): PlaywrightCrawler {
  return new OnePageCrawler({
    configuration: pool.configuration,
    browserPool: pool.browserPool,
    requestHandlerTimeoutSecs: HANDLER_TIMEOUT_SECS,
    requestHandler: ({ page }) => run(page),
  });
}

async function closeOnAbort(page: Page, signal: AbortSignal | undefined): Promise<void> {
  if (signal?.aborted) await page.close();
  const close = () => void page.close().catch(() => undefined); // already closed
  signal?.addEventListener("abort", close, { once: true });
  page.once("close", () => signal?.removeEventListener("abort", close));
}

/** Opens a page in a browser Crawlee launches, runs `use` on it and closes the browser, whatever happens. */
export async function onEnginePage<T>(opts: EngineOptions, use: (page: Page) => Promise<T>): Promise<T> {
  log.setLevel(log.LEVELS.ERROR);
  const configuration = new Configuration({ persistStorage: false, purgeOnStart: true, disableBrowserSandbox: !CHROME_SANDBOX });
  const browserPool = enginePool(opts, configuration);
  type Outcome = { ok: true; value: T } | { ok: false; error: unknown };
  let outcome = { ok: false, error: new Error("the browser did not open a page") } as Outcome;
  const crawler = engineCrawler({ configuration, browserPool }, async (page) => {
    try {
      // Inside the try: a failure setting the identity headers ends the Replay with that error.
      if (opts.identity?.headers && Object.keys(opts.identity.headers).length) await page.setExtraHTTPHeaders(opts.identity.headers);
      await closeOnAbort(page, opts.signal);
      outcome = { ok: true, value: await use(page) };
    } catch (error) {
      outcome = { ok: false, error };
    }
  });
  try {
    // The URL only names the job: with skipNavigation nothing is fetched.
    await crawler.run([{ url: "http://replay.invalid/", uniqueKey: `replay-${Date.now()}-${Math.random()}`, skipNavigation: true }]);
  } finally {
    await browserPool.destroy();
  }
  if (!outcome.ok) throw outcome.error;
  return outcome.value;
}
