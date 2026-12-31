/**
 * The step interpreter: runs a Workflow's first `ui` strategy, step by step, on the page the engine (engine.ts,
 * Crawlee) opens. The Workflow JSON is the whole script. Every Replay comes through here: the Unattended test,
 * scheduled Replays and the Watch replay.
 *
 * Supported: setViewport, navigate, waitForElement, click, doubleClick, hover, change, keyDown/keyUp, scroll,
 *            forEach, extract, paginate(nextButton). Others are reported as skipped.
 */
import { assertNever, type FieldExtraction, type Strategy, type Workflow, type WorkflowStep } from "@webcrawler/dsl";
import { errors, type ElementHandle, type Locator, type Page } from "playwright";
import { readPath, type EntryPaths } from "./entry-path.js";
import { onEnginePage, type EngineOptions } from "./engine.js";
import { bringWindowToFront } from "./window.js";
import { resolveOnce, resolveWithin, toLocator, type Root, type Selector } from "./locators.js";
import { applyRegex, applyTransforms } from "./transforms.js";

export type ItemValues = Record<string, string | null>;

export type ReplayEvent =
  | { type: "step"; id: string; stepType: string; ms: number }
  | { type: "fallback-selector"; id: string; candidate: number; selector: Selector }
  | { type: "skipped"; id: string; stepType: string; reason: string }
  /** A page of the List is about to be read. `url`: the address it is at. */
  | { type: "page"; id: string; page: number; url: string }
  /** The List was found on the page, with this many entries. The Item limit may leave some of them unread. */
  | { type: "entries"; id: string; count: number }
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
  /**
   * Watch mode: a visible window in front, slowed down, scrolling to and outlining each element before it is clicked
   * and each list entry as it is read, so a person can follow the replay.
   */
  watch?: boolean;
  /** Also notes where each entry and its Fields were read, to check them all (golden.ts). A normal Replay does not need it. */
  readPaths?: boolean;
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
  /** Selectors of steps that found nothing on any page, where a later candidate of the same step did. */
  staleSelectors: Selector[];
  /** Where the Items that came from an entry of a List were read. Empty unless `readPaths` asked for it. */
  paths: ReadonlyMap<ItemValues, EntryPaths>;
}

/** A replay that finds no items still finishes: a quiet day can be genuine, so the person decides. */
export const NO_ITEMS_WARNING = "No items extracted. Ignore it if there was nothing new; otherwise the site may have changed.";

export class StepError extends Error {
  override name = "StepError";
  constructor(
    readonly stepId: string,
    message: string,
    options?: ErrorOptions,
  ) {
    super(`step "${stepId}": ${message}`, options);
  }
}

const firstLine = (e: unknown): string => (e instanceof Error ? e.message : String(e)).split("\n")[0]!;

/** The website did not serve an address the Workflow opens: an error answer (4xx or 5xx), or no answer at all. */
export class SiteRefusedError extends StepError {}

/** The page went away while it was being read, so what was or was not found on it says nothing about the website. */
export class PageClosedError extends Error {
  override name = "PageClosedError";
  constructor(cause: unknown) {
    super("the page was closed, or it crashed, before the visit was over. Try again.", { cause });
  }
}

class StopReplay extends Error {}

interface OpenEntry {
  element: ElementHandle<Element>;
  paths: EntryPaths;
}

interface ReplayContext {
  page: Page;
  workflow: Workflow;
  vars: Map<string, Locator>;
  item: ItemValues | null;
  items: ItemValues[];
  /** The entry being read, when its paths are asked for. */
  entry: OpenEntry | null;
  paths: Map<ItemValues, EntryPaths>;
  events: ReplayEvent[];
  opts: ReplayOptions;
  emit: (e: ReplayEvent) => void;
  /** Step ids already reported as skipped (report once, not per item). */
  skipped: Set<string>;
  /** Optional pop-up clicks skipped because the pop-up did not appear, named if a later step fails. */
  absentPopups: string[];
  /** Step selectors that found something, as JSON. */
  matchedSelectors: Set<string>;
  /** Step selectors that found nothing where a later candidate did, by their JSON. */
  passedOverSelectors: Map<string, Selector>;
  ended?: EndReason;
  hasCrashed: boolean;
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
/** How long an option may take to arrive by itself before the drop-down is opened for it. */
const OPTION_WAIT_MS = 2_000;

/** Watch mode: scroll the element into view and outline it for a moment (clicks orange, list entries blue). */
async function show(ctx: ReplayContext, el: Locator, kind: "action" | "item" = "action"): Promise<void> {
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
    .catch(() => undefined); // the highlight is only a visual aid: the replay goes on without it
  await new Promise((r) => setTimeout(r, kind === "action" ? 700 : 250));
}

/** How long a step waits when neither it nor the Workflow says so. */
export const DEFAULT_TIMEOUT_MS = 30_000;

function timeoutFor(step: WorkflowStep, ctx: ReplayContext): number {
  return step.timeout ?? ctx.workflow.timeout ?? ctx.opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
}

/** Notes which of a step's candidates found its element, and reports it when that was not the first one. */
function noteMatch(ctx: ReplayContext, id: string, { selectors, candidate }: { selectors: Selector[]; candidate: number }): void {
  const selector = selectors[candidate]!;
  ctx.matchedSelectors.add(JSON.stringify(selector));
  for (const earlier of selectors.slice(0, candidate)) ctx.passedOverSelectors.set(JSON.stringify(earlier), earlier);
  if (candidate > 0) ctx.emit({ type: "fallback-selector", id, candidate, selector });
}

/** The selectors that never found anything in this Replay, on any page, although their step's element was there. */
function findStaleSelectors({ matchedSelectors, passedOverSelectors }: ReplayContext): Selector[] {
  return [...passedOverSelectors].filter(([json]) => !matchedSelectors.has(json)).map(([, selector]) => selector);
}

async function locate(ctx: ReplayContext, step: WorkflowStep & { selectors: Selector[] }, root: Root = ctx.page) {
  const r = await resolveWithin(root, step.selectors, timeoutFor(step, ctx));
  if (!r) throw new StepError(step.id, `no selector candidate matched within ${timeoutFor(step, ctx)} ms`);
  noteMatch(ctx, step.id, { selectors: step.selectors, candidate: r.candidate });
  return r.locator.first();
}

/** The pop-up's element once it shows, or nothing if it did not show within POPUP_WAIT_MS (or the step's shorter timeout). */
async function findPopup(ctx: ReplayContext, step: WorkflowStep & { selectors: Selector[] }): Promise<Locator | undefined> {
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

/** The first selector (tried in order) whose `scan` finds an element; a selector that is invalid on this page is skipped. */
async function scanCandidates(
  page: Page,
  selectors: Selector[],
  scan: (loc: Locator) => Promise<Locator | undefined>,
): Promise<Locator | undefined> {
  for (const sel of selectors) {
    let hit: Locator | undefined;
    try {
      hit = await scan(toLocator(page, sel));
    } catch {
      continue; // invalid selector on this page; try the next candidate
    }
    if (hit) return hit;
  }
  return undefined;
}

/**
 * The next-page control. When the Workflow recorded the control's text, only an element with that tag and that text
 * counts: a position can hold "Previous" on one page and "Next" on another. The saved selectors are tried first, then
 * every element of that tag on the page. Without recorded text, the first selector that matches is taken.
 */
async function findNextControl(
  page: Page,
  step: { selectors?: Selector[]; fingerprint?: { tag: string; text?: string } },
): Promise<Locator | undefined> {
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
        const own =
          e instanceof HTMLInputElement && ["button", "submit", "reset"].includes(type)
            ? e.value
            : ((e as HTMLElement).innerText ?? e.textContent ?? "");
        const label = e.getAttribute("aria-label") ?? "";
        const ownText = own.replace(/\s+/g, " ").trim().toLowerCase().slice(0, 200);
        return ownText === wanted || label.replace(/\s+/g, " ").trim().toLowerCase() === wanted;
      },
      [want, tag] as [string, string],
    );
  const scan = async (loc: Locator): Promise<Locator | undefined> => {
    const n = Math.min(await loc.count(), 200);
    for (let i = 0; i < n; i++) if (await isMatch(loc.nth(i))) return loc.nth(i);
    return undefined;
  };
  return (await scanCandidates(page, selectors, scan)) ?? scan(page.locator(tag));
}

/**
 * Waits until the page stops changing after an action (a filter or page-size choice reloading the list), so the
 * next step does not read the old content. At most SETTLE_MAX_MS.
 */
async function settle(page: Page): Promise<void> {
  const deadline = Date.now() + SETTLE_MAX_MS;
  let last = await pageSignature(page).catch(() => ""); // the page is navigating: compare against an empty signature
  let stableSince = Date.now();
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 150));
    const now = await pageSignature(page).catch(() => last); // the page is navigating: count it as unchanged
    if (now !== last) {
      last = now;
      stableSince = Date.now();
      continue;
    }
    if (Date.now() - stableSince >= SETTLE_QUIET_MS) return;
  }
}

function emitItem(ctx: ReplayContext, item: ItemValues) {
  const full = { ...(ctx.workflow.constants ?? {}), ...item };
  ctx.items.push(full);
  if (ctx.entry) ctx.paths.set(full, ctx.entry.paths);
  ctx.emit({ type: "item", item: full });
  if (ctx.opts.maxItems !== undefined && ctx.items.length >= ctx.opts.maxItems) {
    ctx.ended = "max-items";
    throw new StopReplay();
  }
}

/** A failure as the Replay reports it: stops and step errors pass through, anything else is named after its step. */
function stepFailure(e: unknown, step: WorkflowStep): Error {
  if (e instanceof StepError || e instanceof StopReplay) return e;
  return new StepError(step.id, firstLine(e));
}

async function runSteps(steps: WorkflowStep[], ctx: ReplayContext): Promise<void> {
  for (const step of steps) {
    const started = Date.now();
    try {
      await runStep(step, ctx);
    } catch (e) {
      throw stepFailure(e, step);
    }
    ctx.emit({ type: "step", id: step.id, stepType: step.type, ms: Date.now() - started });
  }
}

type StepOf<T extends WorkflowStep["type"]> = Extract<WorkflowStep, { type: T }>;

async function runStep(step: WorkflowStep, ctx: ReplayContext): Promise<void> {
  switch (step.type) {
    case "setViewport":
      return runSetViewport(step, ctx);
    case "navigate":
      return runNavigate(step, ctx);
    case "waitForElement":
      return runWaitForElement(step, ctx);
    case "click":
      return runClick(step, ctx);
    case "doubleClick":
      return runDoubleClick(step, ctx);
    case "hover":
      return runHover(step, ctx);
    case "change":
      return runChange(step, ctx);
    case "keyDown":
      return runKeyDown(step, ctx);
    case "keyUp":
      return runKeyUp(step, ctx);
    case "scroll":
      return runScroll(step, ctx);
    case "forEach":
      return runForEach(step, ctx);
    case "extract":
      return runExtract(step, ctx);
    case "paginate":
      return runPaginate(step, ctx);
    case "download":
    case "httpRequest":
    case "close":
    case "emulateNetworkConditions":
    case "waitForExpression":
      return skipStep(step, ctx);
    default:
      return assertNever(step);
  }
}

async function runSetViewport(step: StepOf<"setViewport">, ctx: ReplayContext): Promise<void> {
  await ctx.page.setViewportSize({ width: step.width, height: step.height });
}

/** The message for a page the site refused to serve, with the page title when it has one. */
function navigateRefusal(status: number, title: string, isVisible: boolean): string {
  let named = "";
  if (title) named = ` (“${title}”)`;
  const advice = isVisible
    ? "It may be refusing automated browsers or limiting requests."
    : "Some sites refuse hidden (headless) browsers: try watching the replay in a visible browser.";
  return `the site answered ${status}${named} instead of the page. ${advice}`;
}

async function runNavigate(step: StepOf<"navigate">, ctx: ReplayContext): Promise<void> {
  const options = { waitUntil: "domcontentloaded", timeout: timeoutFor(step, ctx) } as const;
  const res = await ctx.page.goto(step.url, options).catch((e: unknown) => {
    throw new SiteRefusedError(step.id, firstLine(e), { cause: e });
  });
  if (!res || res.status() < 400) return;
  const title = await ctx.page.title().catch(() => ""); // the page is closing: an empty title
  const isVisible = ctx.opts.headless === false || ctx.opts.watch === true;
  throw new SiteRefusedError(step.id, navigateRefusal(res.status(), title, isVisible));
}

const COUNT_CHECKS: Record<"==" | ">=" | "<=", (n: number, want: number) => boolean> = {
  "==": (n, want) => n === want,
  ">=": (n, want) => n >= want,
  "<=": (n, want) => n <= want,
};

/** The index of the first selector candidate whose element count (and visibility) satisfies the step, if any. */
async function firstSatisfiedCandidate(page: Page, step: StepOf<"waitForElement">, want: number): Promise<number | undefined> {
  const countOk = COUNT_CHECKS[step.operator ?? "=="];
  for (const [i, s] of step.selectors.entries()) {
    const r = await resolveOnce(page, [s], 0);
    if (!r) continue;
    const visibleOk = step.visible === false || r.count === 0 || (await r.locator.first().isVisible());
    if (countOk(r.count, want) && visibleOk) return i;
  }
  return undefined;
}

function noteFallback(ctx: ReplayContext, step: StepOf<"waitForElement">, candidate: number): void {
  if (candidate === 0) return;
  ctx.emit({ type: "fallback-selector", id: step.id, candidate, selector: step.selectors[candidate]! });
}

async function runWaitForElement(step: StepOf<"waitForElement">, ctx: ReplayContext): Promise<void> {
  const timeout = timeoutFor(step, ctx);
  const want = step.count ?? 1;
  const deadline = Date.now() + timeout;
  for (;;) {
    const found = await firstSatisfiedCandidate(ctx.page, step, want);
    if (found !== undefined) return noteFallback(ctx, step, found);
    if (Date.now() >= deadline) {
      throw new StepError(step.id, `no candidate reached count ${step.operator ?? "=="} ${want} within ${timeout} ms`);
    }
    await new Promise((r) => setTimeout(r, 100));
  }
}

/** An optional click: the pop-up may not appear, and then the step is skipped and noted. */
async function clickPopup(step: StepOf<"click">, ctx: ReplayContext): Promise<void> {
  const popup = await findPopup(ctx, step);
  if (!popup) {
    ctx.absentPopups.push(step.id);
    ctx.emit({ type: "skipped", id: step.id, stepType: step.type, reason: "the pop-up did not appear" });
    return;
  }
  await show(ctx, popup);
  await popup.click({ timeout: timeoutFor(step, ctx) });
  await settle(ctx.page);
}

async function runClick(step: StepOf<"click">, ctx: ReplayContext): Promise<void> {
  if (step.optional) return clickPopup(step, ctx);
  const timeout = timeoutFor(step, ctx);
  const el = await locate(ctx, step);
  await show(ctx, el);
  await el.click({ timeout });
  const nav = step.assertedEvents?.find((e) => e.type === "navigation" && e.url);
  if (nav?.url) await ctx.page.waitForURL(nav.url, { timeout, waitUntil: "domcontentloaded" }).catch(() => undefined); // the URL may not change: the next step's wait decides
  await settle(ctx.page);
}

async function runDoubleClick(step: StepOf<"doubleClick">, ctx: ReplayContext): Promise<void> {
  const el = await locate(ctx, step);
  await show(ctx, el);
  await el.dblclick({ timeout: timeoutFor(step, ctx) });
}

async function runHover(step: StepOf<"hover">, ctx: ReplayContext): Promise<void> {
  const el = await locate(ctx, step);
  await show(ctx, el);
  await el.hover({ timeout: timeoutFor(step, ctx) });
  await ctx.page.waitForTimeout(HOVER_SETTLE_MS); // menus often open after a short delay or transition
}

async function runChange(step: StepOf<"change">, ctx: ReplayContext): Promise<void> {
  const el = await locate(ctx, step);
  await show(ctx, el);
  const timeout = timeoutFor(step, ctx);
  if (await isDropDown(el)) await chooseOption(el, step.value, timeout);
  else await el.fill(step.value, { timeout });
}

/** Some drop-downs load their options only when a person opens them. */
async function chooseOption(el: Locator, value: string, timeout: number): Promise<void> {
  try {
    await el.selectOption(value, { timeout: Math.min(OPTION_WAIT_MS, timeout) });
  } catch (e) {
    if (!(e instanceof errors.TimeoutError)) throw e;
    await el.click({ timeout });
    await el.blur({ timeout }); // closes the list again
    await el.selectOption(value, { timeout });
  }
}

/** Read by selector, not by a function sent to the page: a website can change what the page's own functions answer. */
async function isDropDown(el: Locator): Promise<boolean> {
  return (await el.and(el.page().locator("select")).count()) > 0;
}

async function runKeyDown(step: StepOf<"keyDown">, ctx: ReplayContext): Promise<void> {
  await ctx.page.keyboard.down(step.key);
}

async function runKeyUp(step: StepOf<"keyUp">, ctx: ReplayContext): Promise<void> {
  await ctx.page.keyboard.up(step.key);
}

async function runScroll(step: StepOf<"scroll">, ctx: ReplayContext): Promise<void> {
  if (step.selectors) {
    const el = await locate(ctx, { ...step, selectors: step.selectors });
    await el.scrollIntoViewIfNeeded({ timeout: timeoutFor(step, ctx) });
    return;
  }
  await ctx.page.evaluate(([x, y]) => window.scrollTo(x ?? 0, y ?? 0), [step.x, step.y]);
}

async function openEntry(ctx: ReplayContext, entry: Locator): Promise<OpenEntry | null> {
  if (!ctx.opts.readPaths) return null;
  const element = (await entry.elementHandle()) as ElementHandle<Element>;
  return { element, paths: { entry: (await readPath(entry, null)) ?? [], fields: new Map() } };
}

/** Reads one list entry: runs the step's own steps with a fresh Item, and emits the Item if it has any fields. */
async function readListEntry(step: StepOf<"forEach">, ctx: ReplayContext, entry: Locator): Promise<void> {
  ctx.vars.set(step.as, entry);
  await show(ctx, entry, "item");
  const outer = { item: ctx.item, entry: ctx.entry };
  ctx.item = {};
  ctx.entry = await openEntry(ctx, entry);
  await runSteps(step.steps, ctx);
  const found = ctx.item;
  ctx.item = outer.item;
  if (Object.keys(found).length) emitItem(ctx, found);
  await ctx.entry?.element.dispose();
  ctx.entry = outer.entry;
}

async function runForEach(step: StepOf<"forEach">, ctx: ReplayContext): Promise<void> {
  const r = await resolveWithin(ctx.page, step.itemSelectors, timeoutFor(step, ctx));
  // An empty list is not an error: a quiet day can be genuine. The replay ends with the no-items warning.
  if (!r) return;
  noteMatch(ctx, step.id, { selectors: step.itemSelectors, candidate: r.candidate });
  ctx.emit({ type: "entries", id: step.id, count: r.count });
  const n = Math.min(r.count, step.maxItems ?? Infinity);
  for (let i = 0; i < n; i++) await readListEntry(step, ctx, r.locator.nth(i));
  ctx.vars.delete(step.as);
}

interface FieldLookup {
  step: StepOf<"extract">;
  ctx: ReplayContext;
  scope: Root;
  field: FieldExtraction;
}

function scopeFor(step: StepOf<"extract">, ctx: ReplayContext): Root {
  if (step.scope === undefined) return ctx.page;
  const scope = ctx.vars.get(step.scope);
  if (!scope) throw new StepError(step.id, `scope "${step.scope}" is not set`);
  return scope;
}

/** The element a field is read from: its first matching selector, or the scope itself when the field names none. */
async function fieldElement({ step, ctx, scope, field }: FieldLookup): Promise<Locator | undefined> {
  if (!field.selectors) return scope !== ctx.page ? (scope as Locator) : undefined;
  const r = await resolveOnce(scope, field.selectors);
  if (!r) return undefined;
  if (r.candidate > 0) {
    ctx.emit({ type: "fallback-selector", id: step.id, candidate: r.candidate, selector: field.selectors[r.candidate]! });
  }
  return r.locator.first();
}

async function runExtract(step: StepOf<"extract">, ctx: ReplayContext): Promise<void> {
  const scope = scopeFor(step, ctx);
  const standalone = ctx.item === null;
  const item = ctx.item ?? {};
  for (const field of step.fields) {
    const el = await fieldElement({ step, ctx, scope, field });
    let raw: string | null = null;
    if (el) raw = field.attribute ? await el.getAttribute(field.attribute) : await el.innerText();
    if (el && ctx.entry && scope !== ctx.page) ctx.entry.paths.fields.set(field.field, await readPath(el, ctx.entry.element));
    if (!el) ctx.emit({ type: "missing-field", id: step.id, field: field.field });
    item[field.field] = applyTransforms(applyRegex(raw, field.regex), field.transforms, ctx.page.url());
  }
  if (standalone) emitItem(ctx, item);
  else ctx.item = item;
}

function isDisabledControl(el: Locator): Promise<boolean> {
  return el.evaluate(
    (e) =>
      e.getAttribute("aria-disabled") === "true" ||
      e.hasAttribute("disabled") ||
      e.getAttribute("aria-hidden") === "true" ||
      /(^|[-_\s])disabled($|\s)/i.test(e.getAttribute("class") ?? "") ||
      getComputedStyle(e).pointerEvents === "none",
  );
}

/** Clicks "next" and waits for the page to change; false when nothing changed in time. */
async function clickAndWaitForChange(ctx: ReplayContext, el: Locator, timeout: number): Promise<boolean> {
  const before = await pageSignature(ctx.page);
  await show(ctx, el);
  await el.click({ timeout });
  const deadline = Date.now() + Math.min(timeout, NEXT_PAGE_WAIT_MS);
  while ((await pageSignature(ctx.page)) === before) {
    // On the last page many sites leave "next" in place but inert: nothing changing is the end of the list.
    if (Date.now() >= deadline) return false;
    await new Promise((r) => setTimeout(r, 100));
  }
  return true;
}

/** Moves to the next page. Returns why the list ended, or nothing once it has moved to a new page. */
async function nextPage(step: StepOf<"paginate">, ctx: ReplayContext, seen: Set<string>): Promise<string | undefined> {
  const timeout = timeoutFor(step, ctx);
  const el = await findNextControl(ctx.page, step);
  if (!el) return "no next-page control on this page";
  if (await isDisabledControl(el)) return "the next-page control is disabled";
  if (!(await el.isVisible())) return "the next-page control is hidden";
  if (!(await clickAndWaitForChange(ctx, el, timeout))) {
    return `clicking next changed nothing for ${Math.round(Math.min(timeout, NEXT_PAGE_WAIT_MS) / 1000)} s`;
  }
  if (seen.has(await pageSignature(ctx.page))) return "clicking next went back to a page already read";
  return undefined;
}

async function runPaginate(step: StepOf<"paginate">, ctx: ReplayContext): Promise<void> {
  if (!SUPPORTED_PAGINATION.has(step.strategy)) {
    ctx.emit({ type: "skipped", id: step.id, stepType: step.type, reason: `${step.strategy} pagination arrives in Phase 4; running page 1 only` });
    await runSteps(step.steps, ctx);
    return;
  }
  const max = step.maxPages ?? 100;
  const seen = new Set<string>(); // what every page read so far looked like, so a page is never read twice
  for (let n = 1; ; n++) {
    ctx.emit({ type: "page", id: step.id, page: n, url: ctx.page.url() });
    await runSteps(step.steps, ctx);
    seen.add(await pageSignature(ctx.page));
    if (n >= max) {
      ctx.ended = "max-pages";
      return;
    }
    const why = await nextPage(step, ctx, seen);
    if (why) {
      ctx.ended = "last-page";
      ctx.emit({ type: "end", id: step.id, page: n, reason: why });
      return;
    }
  }
}

async function skipStep(step: WorkflowStep, ctx: ReplayContext): Promise<void> {
  if (ctx.skipped.has(step.id)) return;
  ctx.skipped.add(step.id);
  ctx.emit({ type: "skipped", id: step.id, stepType: step.type, reason: "not part of the minimal replay (Phase 4)" });
}

function strategyFor(workflow: Workflow, opts: ReplayOptions): Strategy {
  const strategy = opts.strategyId
    ? workflow.strategies.find((s) => s.id === opts.strategyId)
    : workflow.strategies.find((s) => s.kind === "ui");
  if (!strategy) throw new Error(opts.strategyId ? `strategy "${opts.strategyId}" not found` : "the Workflow has no ui strategy");
  return strategy;
}

function engineOptions(workflow: Workflow, opts: ReplayOptions, headless: boolean): EngineOptions {
  const engine: EngineOptions = { headless, identity: workflow.request, signal: opts.signal };
  if (opts.watch) engine.slowMo = 120;
  if (opts.channel) engine.channel = opts.channel;
  return engine;
}

/**
 * Called when a step failed: throws it, unless the Replay was stopped on purpose (Item limit, or the signal) or the
 * watcher closed the window, in which case the Items found so far are kept.
 */
function keepFoundItems(e: unknown, ctx: ReplayContext, page: Page): void {
  const isClosedByWatcher = ctx.opts.watch && page.isClosed() && !ctx.hasCrashed;
  if (!(e instanceof StopReplay) && !ctx.opts.signal?.aborted && !isClosedByWatcher) {
    if (page.isClosed() || ctx.hasCrashed) throw new PageClosedError(e);
    if (e instanceof StepError && ctx.absentPopups.length) {
      e.message += `. A pop-up did not appear this time and was skipped (${ctx.absentPopups.join(", ")}); if the site needs it, record the Workflow again`;
    }
    throw e;
  }
  if (!(e instanceof StopReplay)) ctx.ended = "stopped";
}

/** Some calls on a crashed page never answer. Once it is closed, they all fail at once. */
function closeOnCrash(ctx: ReplayContext): void {
  ctx.page.once("crash", () => {
    ctx.hasCrashed = true;
    void ctx.page.close().catch(() => undefined); // already closed
  });
}

interface PageRun {
  workflow: Workflow;
  strategy: Strategy;
  opts: ReplayOptions;
  headless: boolean;
}

async function replayOnPage(page: Page, run: PageRun): Promise<ReplayContext> {
  const { workflow, strategy, opts } = run;
  const events: ReplayEvent[] = [];
  if (opts.watch && !run.headless) await bringWindowToFront(page, "normal");
  const ctx: ReplayContext = {
    page,
    workflow,
    vars: new Map(),
    item: null,
    items: [],
    entry: null,
    paths: new Map(),
    events,
    opts,
    skipped: new Set(),
    absentPopups: [],
    matchedSelectors: new Set(),
    passedOverSelectors: new Map(),
    hasCrashed: false,
    emit: (e) => {
      events.push(e);
      opts.onEvent?.(e);
    },
  };
  closeOnCrash(ctx);
  try {
    await runSteps(strategy.steps, ctx);
    // What was read while the page went away came back empty, without an error.
    if (ctx.hasCrashed) throw new Error("the page crashed");
    if (opts.watch) await new Promise((r) => setTimeout(r, 1500)); // let the watcher see the end
  } catch (e) {
    keepFoundItems(e, ctx, page);
  }
  return ctx;
}

/** Runs a Workflow's steps on a page the engine opens, then `use` on the page they lead to. */
function runOnEngine<T>(workflow: Workflow, opts: ReplayOptions, use: (page: Page, ctx: ReplayContext) => Promise<T>): Promise<T> {
  const strategy = strategyFor(workflow, opts);
  const headless = opts.headless ?? !opts.watch;
  return onEnginePage(engineOptions(workflow, opts, headless), async (page) =>
    use(page, await replayOnPage(page, { workflow, strategy, opts, headless })),
  );
}

export async function replayWorkflow(workflow: Workflow, opts: ReplayOptions = {}): Promise<ReplayResult> {
  const started = Date.now();
  const ctx = await runOnEngine(workflow, opts, async (_page, finished) => finished);
  const ended = ctx.ended ?? "complete";
  const warnings = ctx.items.length === 0 && ended !== "stopped" ? [NO_ITEMS_WARNING] : [];
  const { items, events, paths } = ctx;
  return { items, events, paths, durationMs: Date.now() - started, ended, warnings, staleSelectors: findStaleSelectors(ctx) };
}

/** Runs a Workflow's steps as a Replay does, then hands the page they lead to over to `use`. */
export function onWorkflowPage<T>(workflow: Workflow, opts: ReplayOptions, use: (page: Page) => Promise<T>): Promise<T> {
  return runOnEngine(workflow, opts, (page) =>
    use(page).catch((e: unknown) => {
      throw page.isClosed() ? new PageClosedError(e) : e;
    }),
  );
}
