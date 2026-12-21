/**
 * Keeps an agent's window on the website the person named. A page that opens another website is held until the person
 * has answered, so the agent cannot get there first. Redirects are held too. What a page loads for itself (pictures,
 * scripts, frames) is not the agent's doing and is left alone.
 */
import type { CDPSession, Page } from "playwright";
import { websiteOf } from "@webcrawler/recorder";

/** The websites an attempt may be on: the one the person named, and those they allowed since. */
export class AllowedWebsites {
  private readonly allowed: Set<string>;
  private readonly refused = new Set<string>();
  private asking: Promise<boolean> | undefined;

  constructor(
    readonly home: string,
    private readonly askPerson: (move: { from: string; to: string }) => Promise<boolean>,
  ) {
    this.allowed = new Set([home]);
  }

  has(website: string): boolean {
    return this.allowed.has(website);
  }

  /** Asks the person once for each website; their answer holds for the rest of the request. `again`: ask after a no. */
  async allows(website: string, { again = false } = {}): Promise<boolean> {
    await this.asking;
    if (this.allowed.has(website)) return true;
    if (this.refused.has(website) && !again) return false;
    this.asking = this.askPerson({ from: this.home, to: website });
    const isAllowed = await this.asking;
    this.asking = undefined;
    (isAllowed ? this.allowed : this.refused).add(website);
    return isAllowed;
  }
}

export interface WebsiteGuard {
  /** Waits until no page is held back for the person's answer. */
  settled(): Promise<void>;
  /** Pages opened so far, refused ones too. */
  opened(): number;
  /** Waits for the person's answers, and returns the websites they refused since the last call. */
  refusals(): Promise<string[]>;
}

export async function guardWebsite(page: Page, websites: AllowedWebsites): Promise<WebsiteGuard> {
  const cdp = await page.context().newCDPSession(page);
  const { frameTree } = await cdp.send("Page.getFrameTree");
  const pending = new Set<Promise<void>>();
  let refused: string[] = [];
  let opened = 0;
  cdp.on("Fetch.requestPaused", ({ requestId, frameId, request }) => {
    const isThePage = frameId === frameTree.frame.id && /^https?:/.test(request.url);
    if (isThePage) opened += 1;
    const website = isThePage ? websiteOf(request.url) : websites.home;
    const answer = release(cdp, requestId, websites.has(website) || websites.allows(website)).then((isAllowed) => {
      if (!isAllowed) refused.push(website);
      pending.delete(answer);
    });
    pending.add(answer);
  });
  await cdp.send("Fetch.enable", { patterns: [{ urlPattern: "*", resourceType: "Document" }] });
  const settled = async () => {
    while (pending.size) await Promise.all(pending);
  };
  return {
    settled,
    opened: () => opened,
    async refusals() {
      await settled();
      const seen = refused;
      refused = [];
      return seen;
    },
  };
}

async function release(cdp: CDPSession, requestId: string, allowed: boolean | Promise<boolean>): Promise<boolean> {
  const isAllowed = await allowed;
  const answer = isAllowed
    ? cdp.send("Fetch.continueRequest", { requestId })
    : cdp.send("Fetch.failRequest", { requestId, errorReason: "Aborted" }); // the window stays on the page it is on
  await answer.catch(() => undefined); // the window was closed, or the page has moved on by itself
  return isAllowed;
}
