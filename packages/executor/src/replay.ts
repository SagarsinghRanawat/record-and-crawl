/**
 * Minimal replay (Phase 3): runs a Workflow's first `ui` strategy in a Playwright browser, with no LLM and no network beyond
 * the target site. It proves a Workflow works end to end. Phase 4 grows this into the full executor (Crawlee, http mode,
 * downloads, API requests, fingerprint scoring, incremental Replays).
 *
 * Supported: setViewport, navigate, waitForElement, click, doubleClick, hover, change, keyDown/keyUp, scroll,
 *            forEach, extract, paginate(nextButton). Others are reported as skipped.
 */
import type { Workflow, WorkflowStep } from "@webcrawler/dsl";
import type { Browser, Locator, Page } from "playwright";
import { identityContextOptions, launchBrowser } from "./browser.js";
import { bringWindowToFront } from "./window.js";
import { resolveOnce, resolveWithin, toLocator, type Root, type Selector } from "./locators.js";
import { applyRegex, applyTransforms } from "./transforms.js";

export type ItemValues = Record<string, string | null>;

export type ReplayEvent =
  | { type: "step"; id: string; stepType: string; ms: number }
  | { type: "fallback-selector"; id: string; candidate: number; selector: Selector }
  | { type: "skipped"; id: string; stepType: string; reason: string }
  | { type: "page"; id: string; page: number }
  /** Pagination decided the list has ended on `page`. */
  | { type: "end"; id: string; page: number; reason: string }
  | { type: "missing-field"; id: string; field: string }
  | { type: "item"; item: ItemValues };

export interface ReplayOptions {
  headless?: boolean;
  channel?: string;
  /** Run this strategy instead of the first `ui` one. */
  strategyId?: string;
  /** Default step timeout when neither step nor Workflow sets one. */
  timeoutMs?: number;
  /** Stop after this many Items (useful for quick checks). */
  maxItems?: number;
  onEvent?: (e: ReplayEvent) => void;
  /** Reuse an existing browser (tests). */
  browser?: Browser;
  /**
   * Watch mode: a visible window in front, slowed down, scrolling to and outlining each element before it is clicked
   * and each list entry as it is read, so a person can follow the replay.
   */
  watch?: boolean;
  /** Stops the replay; the Items found so far are returned. */
  signal?: AbortSignal;
}

/**
 * Why a replay stopped. A list has no "end" marker, so the crawler decides it is done when:
 * - `last-page`: the next-page control is missing, disabled or hidden, or clicking it changes nothing;
 * - `max-pages` / `max-items`: a limit was reached (there may be more);
 * - `complete`: the Workflow has no pagination and ran to its end;
 * - `stopped`: the signal stopped it, or the watcher closed the window.
 */
export type EndReason = "last-page" | "max-pages" | "max-items" | "complete" | "stopped";

export interface ReplayResult {
  items: ItemValues[];
  events: ReplayEvent[];
  durationMs: number;
  ended: EndReason;
  /** Things the person should look at that did not stop the replay, in plain words. */
  warnings: string[];
}

/** A replay that finds no items still finishes: a quiet day can be genuine, so the person decides. */
export const NO_ITEMS_WARNING = "No items extracted. Ignore it if there was nothing new; otherwise the site may have changed.";

export class StepError extends Error {
  override name = "StepError";
  constructor(
    readonly stepId: string,
    message: string,
  ) {
    super(`step "${stepId}": ${message}`);
  }
}

class StopReplay extends Error {}

interface Ctx {
  page: Page;
  workflow: Workflow;
  vars: Map<string, Locator>;
  item: ItemValues | null;
  items: ItemValues[];
  opts: ReplayOptions;
  emit: (e: ReplayEvent) => void;
  /** Step ids already reported as skipped (report once, not per item). */
  skipped: Set<string>;
  /** Optional pop-up clicks skipped because the pop-up did not appear, named if a later step fails. */
  absentPopups: string[];
  ended?: EndReason;
}

/** How long a click on "next" may take to change the page before the list is taken to have ended. */
const NEXT_PAGE_WAIT_MS = 10_000;
/** After a click: the page counts as settled once it has not changed for this long (at most SETTLE_MAX_MS). */
const SETTLE_QUIET_MS = 500;
const SETTLE_MAX_MS = 5_000;

const SUPPORTED_PAGINATION = new Set(["nextButton"]);
/** How long an optional click waits for its pop-up to appear before going on without it. */
export const POPUP_WAIT_MS = 5_000;
/** Pause after a hover so a menu that opens on hover has time to appear. */
const HOVER_SETTLE_MS = 300;

/** Watch mode: scroll the element into view and outline it for a moment (clicks orange, list entries blue). */
async function show(ctx: Ctx, el: Locator, kind: "action" | "item" = "action"): Promise<void> {
  if (!ctx.opts.watch) return;
  await el
    .evaluate(
      (e, k) => {
        const h = e as HTMLElement;
        h.scrollIntoView({ block: "center", behavior: "smooth" });
        const [outline, offset] = [h.style.outline, h.style.outlineOffset];
        h.style.outline = k === "action" ? "3px solid #f59e0b" : "2px solid #2563eb";
        h.style.outlineOffset = "2px";
        setTimeout(
          () => {
            h.style.outline = outline;
            h.style.outlineOffset = offset;
          },
          k === "action" ? 900 : 450,
        );
      },
      kind,
    )
    .catch(() => undefined);
  await new Promise((r) => setTimeout(r, kind === "action" ? 700 : 250));
}

function timeoutFor(step: WorkflowStep, ctx: Ctx): number {
  return step.timeout ?? ctx.workflow.timeout ?? ctx.opts.timeoutMs ?? 30_000;
}

async function locate(ctx: Ctx, step: WorkflowStep & { selectors: Selector[] }, root: Root = ctx.page) {
  const r = await resolveWithin(root, step.selectors, timeoutFor(step, ctx));
  if (!r) throw new StepError(step.id, `no selector candidate matched within ${timeoutFor(step, ctx)} ms`);
  if (r.candidate > 0) ctx.emit({ type: "fallback-selector", id: step.id, candidate: r.candidate, selector: step.selectors[r.candidate]! });
  return r.locator.first();
}

/** The pop-up's element once it shows, or nothing if it did not show within POPUP_WAIT_MS (or the step's shorter timeout). */
async function findPopup(ctx: Ctx, step: WorkflowStep & { selectors: Selector[] }): Promise<Locator | undefined> {
  const deadline = Date.now() + Math.min(POPUP_WAIT_MS, timeoutFor(step, ctx));
  for (;;) {
    const r = await resolveOnce(ctx.page, step.selectors, 0);
    const el = r?.locator.first();
    if (el && (await el.isVisible().catch(() => false))) return el;
    if (Date.now() >= deadline) return undefined;
    await new Promise((res) => setTimeout(res, 100));
  }
}

/** Text signature of the page, used to see that a "next page" click changed the content. */
async function pageSignature(page: Page): Promise<string> {
  return page.evaluate(() => {
    const t = document.body ? document.body.innerText : "";
    let h = 0;
    for (let i = 0; i < t.length; i++) h = (h * 31 + t.charCodeAt(i)) | 0;
    return `${location.href.split("#")[0]}|${t.length}|${h}`; // a bare "#" link is not a new page
  });
}

/**
 * The next-page control. When the Workflow recorded the control's text, only an element with that tag and that text
 * counts: a position can hold "Previous" on one page and "Next" on another. The saved selectors are tried first, then
 * every element of that tag on the page. Without recorded text, the first selector that matches is taken.
 */
async function findNextControl(page: Page, step: { selectors?: Selector[]; fingerprint?: { tag: string; text?: string } }): Promise<Locator | undefined> {
  const selectors = step.selectors ?? [];
  const want = step.fingerprint?.text?.replace(/\s+/g, " ").trim().toLowerCase();
  if (!want) return (await resolveOnce(page, selectors))?.locator.first();
  const tag = step.fingerprint!.tag.toLowerCase();
  // Runs in the page: it declares no function of its own, because `npm start` (tsx) would wrap one in an `__name`
  // helper the page does not have (see packages/cli/test/app-runtime.test.ts).
  const isMatch = (loc: Locator) =>
    loc.evaluate(
      (e, [wanted, tagName]) => {
        if (e.tagName.toLowerCase() !== tagName) return false;
        const type = (e.getAttribute("type") ?? "").toLowerCase();
        const own = e instanceof HTMLInputElement && ["button", "submit", "reset"].includes(type) ? e.value : ((e as HTMLElement).innerText ?? e.textContent ?? "");
        const label = e.getAttribute("aria-label") ?? "";
        return own.replace(/\s+/g, " ").trim().toLowerCase().slice(0, 200) === wanted || label.replace(/\s+/g, " ").trim().toLowerCase() === wanted;
      },
      [want, tag] as [string, string],
    );
  const scan = async (loc: Locator): Promise<Locator | undefined> => {
    const n = Math.min(await loc.count(), 200);
    for (let i = 0; i < n; i++) if (await isMatch(loc.nth(i))) return loc.nth(i);
    return undefined;
  };
  for (const sel of selectors) {
    try {
      const hit = await scan(toLocator(page, sel));
      if (hit) return hit;
    } catch {
      continue; // invalid selector on this page; try the next candidate
    }
  }
  return scan(page.locator(tag));
}

/**
 * Waits until the page stops changing after an action (a filter or page-size choice reloading the list), so the
 * next step does not read the old content. At most SETTLE_MAX_MS.
 */
async function settle(page: Page): Promise<void> {
  const deadline = Date.now() + SETTLE_MAX_MS;
  let last = await pageSignature(page).catch(() => "");
  let stableSince = Date.now();
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 150));
    const now = await pageSignature(page).catch(() => last);
    if (now !== last) {
      last = now;
      stableSince = Date.now();
    } else if (Date.now() - stableSince >= SETTLE_QUIET_MS) return;
  }
}

function emitItem(ctx: Ctx, item: ItemValues) {
  const full = { ...(ctx.workflow.constants ?? {}), ...item };
  ctx.items.push(full);
  ctx.emit({ type: "item", item: full });
  if (ctx.opts.maxItems !== undefined && ctx.items.length >= ctx.opts.maxItems) {
    ctx.ended = "max-items";
    throw new StopReplay();
  }
}

async function runSteps(steps: WorkflowStep[], ctx: Ctx): Promise<void> {
  for (const step of steps) {
    const started = Date.now();
    try {
      await runStep(step, ctx);
    } catch (e) {
      if (e instanceof StepError || e instanceof StopReplay) throw e;
      throw new StepError(step.id, (e as Error).message.split("\n")[0] ?? String(e));
    }
    ctx.emit({ type: "step", id: step.id, stepType: step.type, ms: Date.now() - started });
  }
}

async function runStep(step: WorkflowStep, ctx: Ctx): Promise<void> {
  const { page } = ctx;
  const timeout = timeoutFor(step, ctx);
  switch (step.type) {
    case "setViewport":
      await page.setViewportSize({ width: step.width, height: step.height });
      return;
    case "navigate": {
      const res = await page.goto(step.url, { waitUntil: "domcontentloaded", timeout });
      if (res && res.status() >= 400) {
        const title = await page.title().catch(() => "");
        throw new StepError(
          step.id,
          `the site answered ${res.status()}${title ? ` (“${title}”)` : ""} instead of the page. ` +
            (ctx.opts.watch ? "It may be refusing automated browsers or limiting requests." : "Some sites refuse hidden (headless) browsers: try watching the replay in a visible browser."),
        );
      }
      return;
    }
    case "waitForElement": {
      const op = step.operator ?? "==";
      const want = step.count ?? 1;
      const ok = (n: number) => (op === "==" ? n === want : op === ">=" ? n >= want : n <= want);
      const deadline = Date.now() + timeout;
      for (;;) {
        for (const [i, s] of step.selectors.entries()) {
          const r = await resolveOnce(page, [s], 0);
          if (!r) continue;
          const visibleOk = step.visible === false || r.count === 0 || (await r.locator.first().isVisible());
          if (ok(r.count) && visibleOk) {
            if (i > 0) ctx.emit({ type: "fallback-selector", id: step.id, candidate: i, selector: s });
            return;
          }
        }
        if (Date.now() >= deadline) throw new StepError(step.id, `no candidate reached count ${op} ${want} within ${timeout} ms`);
        await new Promise((r) => setTimeout(r, 100));
      }
    }
    case "click": {
      if (step.optional) {
        const popup = await findPopup(ctx, step);
        if (!popup) {
          ctx.absentPopups.push(step.id);
          ctx.emit({ type: "skipped", id: step.id, stepType: step.type, reason: "the pop-up did not appear" });
          return;
        }
        await show(ctx, popup);
        await popup.click({ timeout });
        await settle(page);
        return;
      }
      const el = await locate(ctx, step);
      await show(ctx, el);
      await el.click({ timeout });
      const nav = step.assertedEvents?.find((e) => e.type === "navigation" && e.url);
      if (nav?.url) await page.waitForURL(nav.url, { timeout, waitUntil: "domcontentloaded" }).catch(() => undefined);
      await settle(page);
      return;
    }
    case "doubleClick": {
      const el = await locate(ctx, step);
      await show(ctx, el);
      await el.dblclick({ timeout });
      return;
    }
    case "hover": {
      const el = await locate(ctx, step);
      await show(ctx, el);
      await el.hover({ timeout });
      await page.waitForTimeout(HOVER_SETTLE_MS); // menus often open after a short delay or transition
      return;
    }
    case "change": {
      const el = await locate(ctx, step);
      await show(ctx, el);
      await el.fill(step.value, { timeout });
      return;
    }
    case "keyDown":
      await page.keyboard.down(step.key);
      return;
    case "keyUp":
      await page.keyboard.up(step.key);
      return;
    case "scroll":
      if (step.selectors) await (await locate(ctx, { ...step, selectors: step.selectors })).scrollIntoViewIfNeeded({ timeout });
      else await page.evaluate(([x, y]) => window.scrollTo(x ?? 0, y ?? 0), [step.x, step.y]);
      return;
    case "forEach": {
      const r = await resolveWithin(page, step.itemSelectors, timeout);
      // An empty list is not an error: a quiet day can be genuine. The replay ends with the no-items warning.
      if (!r) return;
      if (r.candidate > 0) ctx.emit({ type: "fallback-selector", id: step.id, candidate: r.candidate, selector: step.itemSelectors[r.candidate]! });
      const n = Math.min(r.count, step.maxItems ?? Infinity);
      for (let i = 0; i < n; i++) {
        ctx.vars.set(step.as, r.locator.nth(i));
        await show(ctx, r.locator.nth(i), "item");
        const outer = ctx.item;
        ctx.item = {};
        await runSteps(step.steps, ctx);
        const found = ctx.item;
        ctx.item = outer;
        if (Object.keys(found).length) emitItem(ctx, found);
      }
      ctx.vars.delete(step.as);
      return;
    }
    case "extract": {
      let scope: Root = page;
      if (step.scope !== undefined) {
        const v = ctx.vars.get(step.scope);
        if (!v) throw new StepError(step.id, `scope "${step.scope}" is not set`);
        scope = v;
      }
      const standalone = ctx.item === null;
      const item = ctx.item ?? {};
      for (const f of step.fields) {
        let el: Locator | undefined;
        if (f.selectors) {
          const r = await resolveOnce(scope, f.selectors);
          if (r) {
            el = r.locator.first();
            if (r.candidate > 0) ctx.emit({ type: "fallback-selector", id: step.id, candidate: r.candidate, selector: f.selectors[r.candidate]! });
          }
        } else if (scope !== page) {
          el = scope as Locator;
        }
        let raw: string | null = null;
        if (el) raw = f.attribute ? await el.getAttribute(f.attribute) : await el.innerText();
        else ctx.emit({ type: "missing-field", id: step.id, field: f.field });
        item[f.field] = applyTransforms(applyRegex(raw, f.regex), f.transforms, page.url());
      }
      if (standalone) emitItem(ctx, item);
      else ctx.item = item;
      return;
    }
    case "paginate": {
      if (!SUPPORTED_PAGINATION.has(step.strategy)) {
        ctx.emit({ type: "skipped", id: step.id, stepType: step.type, reason: `${step.strategy} pagination arrives in Phase 4; running page 1 only` });
        await runSteps(step.steps, ctx);
        return;
      }
      const max = step.maxPages ?? 100;
      const seen = new Set<string>(); // what every page read so far looked like, so a page is never read twice
      for (let n = 1; ; n++) {
        ctx.emit({ type: "page", id: step.id, page: n });
        await runSteps(step.steps, ctx);
        seen.add(await pageSignature(page));
        if (n >= max) {
          ctx.ended = "max-pages";
          return;
        }
        const end = (why: string) => {
          ctx.ended = "last-page";
          ctx.emit({ type: "end", id: step.id, page: n, reason: why });
        };
        const el = await findNextControl(page, step);
        if (!el) return end("no next-page control on this page");
        const disabled = await el.evaluate(
          (e) =>
            e.getAttribute("aria-disabled") === "true" ||
            e.hasAttribute("disabled") ||
            e.getAttribute("aria-hidden") === "true" ||
            /(^|[-_\s])disabled($|\s)/i.test(e.getAttribute("class") ?? "") ||
            getComputedStyle(e).pointerEvents === "none",
        );
        if (disabled) return end("the next-page control is disabled");
        if (!(await el.isVisible())) return end("the next-page control is hidden");
        const before = await pageSignature(page);
        await show(ctx, el);
        await el.click({ timeout });
        const deadline = Date.now() + Math.min(timeout, NEXT_PAGE_WAIT_MS);
        while ((await pageSignature(page)) === before) {
          // On the last page many sites leave "next" in place but inert: nothing changing is the end of the list.
          if (Date.now() >= deadline) return end(`clicking next changed nothing for ${Math.round(Math.min(timeout, NEXT_PAGE_WAIT_MS) / 1000)} s`);
          await new Promise((r) => setTimeout(r, 100));
        }
        if (seen.has(await pageSignature(page))) return end("clicking next went back to a page already read");
      }
    }
    case "download":
    case "httpRequest":
    case "close":
    case "emulateNetworkConditions":
    case "waitForExpression":
      if (!ctx.skipped.has(step.id)) {
        ctx.skipped.add(step.id);
        ctx.emit({ type: "skipped", id: step.id, stepType: step.type, reason: "not part of the minimal replay (Phase 4)" });
      }
      return;
  }
}

export async function replayWorkflow(workflow: Workflow, opts: ReplayOptions = {}): Promise<ReplayResult> {
  const strategy = opts.strategyId
    ? workflow.strategies.find((s) => s.id === opts.strategyId)
    : workflow.strategies.find((s) => s.kind === "ui");
  if (!strategy) throw new Error(opts.strategyId ? `strategy "${opts.strategyId}" not found` : "the Workflow has no ui strategy");

  const started = Date.now();
  const events: ReplayEvent[] = [];
  const launch: { headless: boolean; channel?: string; slowMo?: number } = { headless: opts.headless ?? !opts.watch };
  if (opts.watch) launch.slowMo = 120;
  if (opts.channel !== undefined) launch.channel = opts.channel;
  const browser = opts.browser ?? (await launchBrowser(launch));
  const context = await browser.newContext(identityContextOptions(workflow.request));
  const page = await context.newPage();
  if (opts.watch && !launch.headless) await bringWindowToFront(page, "normal");
  const stop = () => void context.close().catch(() => undefined);
  opts.signal?.addEventListener("abort", stop, { once: true });
  const ctx: Ctx = {
    page,
    workflow,
    vars: new Map(),
    item: null,
    items: [],
    opts,
    skipped: new Set(),
    absentPopups: [],
    emit: (e) => {
      events.push(e);
      opts.onEvent?.(e);
    },
  };
  try {
    await runSteps(strategy.steps, ctx);
    if (opts.watch) await new Promise((r) => setTimeout(r, 1500)); // let the watcher see the end
  } catch (e) {
    // Stopped on purpose (Item limit, or the signal) or the watcher closed the window: keep what was found.
    const closed = opts.watch && page.isClosed();
    if (!(e instanceof StopReplay) && !opts.signal?.aborted && !closed) {
      if (e instanceof StepError && ctx.absentPopups.length)
        e.message += `. A pop-up did not appear this time and was skipped (${ctx.absentPopups.join(", ")}); if the site needs it, record the Workflow again`;
      throw e;
    }
    if (!(e instanceof StopReplay)) ctx.ended = "stopped";
  } finally {
    opts.signal?.removeEventListener("abort", stop);
    await context.close().catch(() => undefined);
    if (!opts.browser) await browser.close();
  }
  const ended = ctx.ended ?? "complete";
  const warnings = ctx.items.length === 0 && ended !== "stopped" ? [NO_ITEMS_WARNING] : [];
  return { items: ctx.items, events, durationMs: Date.now() - started, ended, warnings };
}
