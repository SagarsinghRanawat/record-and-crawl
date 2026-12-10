/**
 * Browser launch with a predictable fallback, so nothing needs downloading on developer machines:
 *   WEBCRAWLER_BROWSER_CHANNEL (if set) → Playwright's bundled Chromium (Docker/CI) → installed Chrome → installed Edge.
 */
import { chromium, type Browser, type LaunchOptions } from "playwright";
import type { RequestIdentity } from "@webcrawler/dsl";
import { readSettings } from "@webcrawler/settings";

export interface LaunchBrowserOptions {
  headless?: boolean;
  /** Force a channel: "chromium" (bundled), "chrome", "msedge", … */
  channel?: string;
  slowMo?: number;
  /** Extra browser command-line switches, e.g. --start-maximized. */
  args?: string[];
}

/**
 * Chrome's sandbox stays on: Playwright turns it off unless asked, and Chrome then warns about "--no-sandbox" in a
 * visible window. Chrome cannot sandbox as root on Linux (the Docker image runs as root), so only there it is off.
 */
export const CHROME_SANDBOX = !(process.platform === "linux" && process.getuid?.() === 0);

export async function launchBrowser(opts: LaunchBrowserOptions = {}): Promise<Browser> {
  const forced = opts.channel ?? readSettings().browserChannel;
  const order = forced ? [forced] : ["chromium", "chrome", "msedge"];
  const errors: string[] = [];
  for (const channel of order) {
    const launch: LaunchOptions = { headless: opts.headless ?? true, chromiumSandbox: CHROME_SANDBOX };
    if (opts.slowMo !== undefined) launch.slowMo = opts.slowMo;
    if (opts.args) launch.args = opts.args;
    if (channel !== "chromium") launch.channel = channel;
    try {
      return await chromium.launch(launch);
    } catch (e) {
      errors.push(`${channel}: ${(e as Error).message.split("\n")[0]}`);
    }
  }
  throw new Error(`No usable Chromium-based browser.\n${errors.join("\n")}\nInstall one with: npx playwright install chromium`);
}

/** Playwright context options for a Workflow's Request identity (User-Agent and extra headers on every request). */
export function identityContextOptions(identity: RequestIdentity | undefined): { userAgent?: string; extraHTTPHeaders?: Record<string, string> } {
  const out: { userAgent?: string; extraHTTPHeaders?: Record<string, string> } = {};
  if (identity?.userAgent) out.userAgent = identity.userAgent;
  if (identity?.headers && Object.keys(identity.headers).length) out.extraHTTPHeaders = { ...identity.headers };
  return out;
}
