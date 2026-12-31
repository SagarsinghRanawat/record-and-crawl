/**
 * Which selectors are plain CSS, or `xpath/` with an XPath expression. The browser itself decides, on an empty page:
 * Playwright also accepts syntax of its own (`:visible`, `>>`, `text=`), which no list of forbidden words would cover.
 */
import { onEnginePage } from "./engine.js";

export function findNonStandardSelectors(selectors: readonly string[], signal?: AbortSignal): Promise<string[]> {
  return onEnginePage({ headless: true, signal }, (page) =>
    page.evaluate(
      (all) =>
        all.filter((selector) => {
          try {
            if (selector.startsWith("xpath/")) document.createExpression(selector.slice("xpath/".length));
            else document.querySelector(selector);
            return false;
          } catch {
            return true; // the browser cannot parse it
          }
        }),
      [...selectors],
    ),
  );
}
