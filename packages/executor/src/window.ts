/**
 * Bringing a headed browser window in front of the user's other windows.
 *
 * Windows does not let a background process (our Node server) put its new window in front, so the recording window
 * opened behind the user's own browser. Minimizing and restoring the window through the DevTools protocol does bring
 * it to the front (checked on Windows 11 with Chrome). Chromium only; failures are ignored.
 */
import { spawn } from "node:child_process";
import type { Page } from "playwright";

/** Opens an address in the person's own default browser. Quietly does nothing on a computer without one. */
export function openInDefaultBrowser(url: string): void {
  const [command, args] = openCommand(url);
  spawn(command, args, { detached: true, stdio: "ignore" })
    .on("error", () => undefined) // no browser to open: callers say what to do instead
    .unref();
}

function openCommand(url: string): [string, string[]] {
  if (process.platform === "win32") return ["cmd", ["/c", "start", "", url]];
  if (process.platform === "darwin") return ["open", [url]];
  return ["xdg-open", [url]];
}

async function restoreWindow(page: Page, state: "normal" | "maximized"): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  try {
    const { windowId } = (await cdp.send("Browser.getWindowForTarget")) as { windowId: number };
    await cdp.send("Browser.setWindowBounds", { windowId, bounds: { windowState: "minimized" } });
    await cdp.send("Browser.setWindowBounds", { windowId, bounds: { windowState: "normal" } });
    if (state === "maximized") await cdp.send("Browser.setWindowBounds", { windowId, bounds: { windowState: "maximized" } });
  } finally {
    await cdp.detach().catch(() => undefined); // the session is already gone with its page
  }
}

export async function bringWindowToFront(page: Page, state: "normal" | "maximized" = "maximized"): Promise<void> {
  try {
    await page.bringToFront();
    await restoreWindow(page, state);
  } catch {
    /* not Chromium, or the window is gone */
  }
}
