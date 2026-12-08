/**
 * Turns Recorder-style selectors into Playwright locators, and resolves a step's candidate list in order.
 *
 * Selector syntax (Chrome Recorder):  css (default) · aria/<name>[role="<role>"] · text/<text> · xpath/<expr> · pierce/<css>
 * An array selector is a chain: each part is looked up inside the previous one (Playwright pierces open shadow roots).
 */
import type { Locator, Page } from "playwright";

export type Root = Page | Locator;
export type Selector = string | string[];

const ARIA = /^aria\/(.*?)(?:\[role="([^"]+)"\])?$/;

function single(root: Root, selector: string): Locator {
  if (selector.startsWith("aria/")) {
    const m = ARIA.exec(selector)!;
    const name = m[1]!;
    const role = m[2];
    return role
      ? root.getByRole(role as Parameters<Page["getByRole"]>[0], { name, exact: true })
      : root.getByText(name, { exact: true });
  }
  if (selector.startsWith("text/")) return root.getByText(selector.slice(5), { exact: true });
  if (selector.startsWith("xpath/")) return root.locator(`xpath=${selector.slice(6)}`);
  if (selector.startsWith("pierce/")) return root.locator(selector.slice(7));
  return root.locator(selector);
}

export function toLocator(root: Root, selector: Selector): Locator {
  const parts = Array.isArray(selector) ? selector : [selector];
  let loc: Locator | undefined;
  for (const part of parts) loc = single(loc ?? root, part);
  if (!loc) throw new Error("empty selector");
  return loc;
}

export interface Resolved {
  locator: Locator;
  /** Index of the candidate that matched; > 0 means the primary selector no longer works. */
  candidate: number;
  count: number;
}

/** First candidate that currently matches at least `min` elements, or undefined. */
export async function resolveOnce(root: Root, selectors: Selector[], min = 1): Promise<Resolved | undefined> {
  for (const [i, s] of selectors.entries()) {
    let count: number;
    try {
      count = await toLocator(root, s).count();
    } catch {
      continue; // invalid selector on this page; try the next candidate
    }
    if (count >= min) return { locator: toLocator(root, s), candidate: i, count };
  }
  return undefined;
}

/** Polls `resolveOnce` until a candidate matches or the timeout passes. */
export async function resolveWithin(root: Root, selectors: Selector[], timeoutMs: number, min = 1): Promise<Resolved | undefined> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const r = await resolveOnce(root, selectors, min);
    if (r || Date.now() >= deadline) return r;
    await new Promise((res) => setTimeout(res, 100));
  }
}
