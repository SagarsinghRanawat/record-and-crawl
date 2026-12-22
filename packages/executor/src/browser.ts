/**
 * Which browser to use, and launching it for a Recording (a person at a live browser). Replays launch it through
 * Crawlee instead (engine.ts), with the same channel and sandbox choice.
 *   WEBCRAWLER_BROWSER_CHANNEL (if set) → Playwright's bundled Chromium when installed → installed Chrome → installed Edge.
 */
import { existsSync } from "node:fs";
import { chromium, type Browser, type LaunchOptions } from "playwright";
import type { RequestIdentity } from "@webcrawler/dsl";
import { readSettings } from "@webcrawler/settings";
import { installedChannel } from "./installed-browser.js";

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
 * visible window. Chrome cannot sandbox as root on Linux, so only there it is off.
 */
export const CHROME_SANDBOX = !(process.platform === "linux" && process.getuid?.() === 0);

/** The browser channel to launch: the setting, else the bundled Chromium when installed, else the computer's own Chrome or Edge. */
export function browserChannel(): string {
  return readSettings().browserChannel ?? (existsSync(chromium.executablePath()) ? "chromium" : installedChannel());
}

export async function launchBrowser(opts: LaunchBrowserOptions = {}): Promise<Browser> {
  const channel = opts.channel ?? browserChannel();
  const launch: LaunchOptions = { headless: opts.headless ?? true, chromiumSandbox: CHROME_SANDBOX };
  if (opts.slowMo !== undefined) launch.slowMo = opts.slowMo;
  if (opts.args) launch.args = opts.args;
  // Always named: "chromium" then runs the full Chromium hidden, not the stripped-down headless shell.
  launch.channel = channel;
  try {
    return await chromium.launch(launch);
  } catch (e) {
    const message =
      `No usable Chromium-based browser.\n${channel}: ${(e as Error).message.split("\n")[0]}\n` +
      "Install Google Chrome, or pick another browser with WEBCRAWLER_BROWSER_CHANNEL.";
    throw new Error(message, { cause: e });
  }
}

interface ContextIdentity {
  userAgent?: string;
  extraHTTPHeaders?: Record<string, string>;
}

/** Playwright context options for a Workflow's Request identity (User-Agent and extra headers on every request). */
export function identityContextOptions(identity: RequestIdentity | undefined): ContextIdentity {
  const out: ContextIdentity = {};
  if (identity?.userAgent) out.userAgent = identity.userAgent;
  if (identity?.headers && Object.keys(identity.headers).length) out.extraHTTPHeaders = { ...identity.headers };
  return out;
}
