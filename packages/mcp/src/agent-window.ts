/** One browser window an agent works in: the page, what the agent sees of it, and the guard that keeps it on the website. */
import { setTimeout as sleep } from "node:timers/promises";
import type { Page } from "playwright";
import { performAction, restPointer, type PageAction } from "./page-actions.js";
import { PageView, type References } from "./page-view.js";
import { Refusal } from "./refusal.js";
import { guardWebsite, type AllowedWebsites, type WebsiteGuard } from "./website-guard.js";

/** A click that opens a page has asked for it by now. */
const REQUEST_STARTS_MS = 200;

export interface ActionOutcome {
  /** What changed on the page, for the agent. */
  report: string;
  /** Why the action led nowhere, when it did: a Recording that holds such an action cannot be replayed. */
  problem?: string;
}

export class AgentWindow {
  private openedTab: string | undefined;
  private isNewPage = true;

  private constructor(
    readonly page: Page,
    readonly view: PageView,
    private readonly guard: WebsiteGuard,
  ) {}

  static async on(page: Page, opts: { websites: AllowedWebsites; references: References }): Promise<AgentWindow> {
    const guard = await guardWebsite(page, opts.websites);
    const window = new AgentWindow(page, await PageView.open(page, opts.references), guard);
    page.on("popup", (tab) => void window.closeTab(tab));
    page.on("domcontentloaded", () => {
      window.isNewPage = true;
    });
    return window;
  }

  async act(action: PageAction): Promise<ActionOutcome> {
    if ("ref" in action && action.kind === "click" && (await this.view.element(action.ref)).opensTab) {
      throw new Refusal("This link opens a new tab, which a Replay cannot follow. Open its address directly instead.");
    }
    // The recorder tells what a hover revealed by what was visible when the pointer last rested, so it rests once first.
    if (this.isNewPage) await restPointer(this.page);
    this.isNewPage = false;
    await performAction(this.page, this.view, action);
    await sleep(REQUEST_STARTS_MS);
    const report = await this.reportChanges();
    const problem = await this.problemAfterAction();
    return problem ? { report, problem } : { report };
  }

  /** What changed, once the page has stopped opening other pages (a script may open one a moment after the click). */
  private async reportChanges(): Promise<string> {
    for (;;) {
      await this.guard.settled();
      const opened = this.guard.opened();
      const report = await this.view.lookForChanges();
      if (this.guard.opened() === opened) return report;
    }
  }

  /** Opens an address, and says when it did not work. */
  async open(url: string): Promise<void> {
    try {
      await this.page.goto(url, { waitUntil: "domcontentloaded", timeout: 0 });
    } catch (e) {
      const refused = await this.guard.refusals();
      if (refused.length) throw new Refusal(`The person did not allow ${refused.join(", ")}, where this address leads.`);
      throw new Refusal(`${url} could not be opened: ${(e as Error).message.split("\n")[0]}`);
    }
  }

  private async problemAfterAction(): Promise<string | undefined> {
    const refused = await this.guard.refusals();
    const tab = this.openedTab;
    this.openedTab = undefined;
    if (refused.length) return `It leads to another website (${refused.join(", ")}), and the person did not allow that.`;
    if (tab) return `It opened a new tab (${tab}), which a Replay cannot follow; the tab was closed. Open that address directly instead.`;
    return undefined;
  }

  private async closeTab(tab: Page): Promise<void> {
    await tab.waitForURL(/^https?:/, { waitUntil: "commit", timeout: 2_000 }).catch(() => undefined); // it stays blank: there is no address to tell
    this.openedTab = tab.url();
    await tab.close().catch(() => undefined); // it closed itself
  }
}
