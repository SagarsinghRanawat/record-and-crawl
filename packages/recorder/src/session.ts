/**
 * A recording session: opens a browser at `url`, injects the recorder/overlay, collects actions and annotations,
 * and writes a recording bundle when the user clicks "Finish recording" (or `stop()` is called).
 *
 * An optional `coach` (the guided tutorial) can watch actions, refuse marks with a message, replace "Finish recording",
 * and show its own panel above the toolbar (`setCoach`). Without a coach the recorder behaves as before.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { FieldSchema, RequestIdentity } from "@webcrawler/dsl";
import { identityContextOptions, launchBrowser } from "@webcrawler/executor";
import type { Browser, BrowserContext, Page } from "playwright";
import { bringWindowToFront } from "./window.js";
import { Bundle, BUNDLE_FORMAT, RecordedStep as RecordedStepSchema, type Annotations, type FieldAnnotation, type RecordedAction, type RecordedStep } from "./bundle.js";

export interface RecordOptions {
  url: string;
  /** Bundle folder (created if missing). */
  outDir: string;
  headless?: boolean;
  channel?: string;
  /** Test-id style attribute preferred for selectors. Default: data-testid. */
  selectorAttribute?: string;
  /** Page size. Default: headless 1280×800; headed, the browser opens maximized and the page fills the window. */
  viewport?: { width: number; height: number };
  coach?: Coach;
  /** Field schema (ADR 0002): `custom` (default) lets the user type keys; `filings` offers the filings fields. */
  schema?: FieldSchema;
  /** User-Agent and extra headers sent to the site (kept in the bundle, so replays send them too). */
  request?: RequestIdentity;
}

export interface RecordResult {
  dir: string;
  bundle: Bundle;
}

/** A mark the user made in the overlay, before it is stored. */
export type MarkEvent =
  | { kind: "list"; value: NonNullable<Annotations["list"]>; meta: { sameItem: boolean } }
  | { kind: "field"; value: FieldAnnotation; meta: Record<string, never> }
  | { kind: "nextPage"; value: NonNullable<Annotations["nextPage"]>; meta: Record<string, never> }
  | { kind: "dedupeKey"; value: string; meta: { explicit: boolean } };

export interface CoachView {
  title: string;
  /** e.g. "Step 2 of 6". */
  progress?: string;
  text: string;
  /** "busy" shows a spinner (work in progress). */
  feedback?: { tone: "ok" | "error" | "info" | "busy"; text: string };
  table?: { columns: string[]; rows: (string | null)[][] };
  /** Short bullet points (lesson recap). */
  bullets?: string[];
  buttons?: { id: string; label: string; primary?: boolean }[];
  /** Where the panel sits. Without it, it sits above the toolbar. */
  point?: CoachPoint;
}

/**
 * What the learner should click next. The panel is placed beside it, with an arrow and a pulsing ring.
 * `mode`: until the toolbar is in that mode, its button is pointed at instead. `targets`: CSS selectors on the page;
 * while marking the list, the second one is used after the first click. `ui`: a toolbar element ("finish").
 * `center`: centred near the top (lesson results).
 */
export interface CoachPoint {
  mode?: "record" | "list" | "field" | "next";
  targets?: string[];
  ui?: "finish";
  center?: boolean;
}

export interface Coach {
  /** Called before a mark is stored. Return a message to refuse it: the overlay shows it and keeps nothing. */
  onMark?(mark: MarkEvent, annotations: Annotations): string | undefined | Promise<string | undefined>;
  /** Called after each recorded action. */
  onAction?(action: RecordedAction): void;
  /**
   * Replaces what "Finish recording" does: the session keeps running. Return a message to refuse
   * (shown in the overlay status line).
   */
  onFinish?(bundle: Bundle): string | undefined | Promise<string | undefined>;
  /** A coach panel button was clicked. */
  onButton?(id: string): void;
}

export interface RecordingSession {
  /** The recorded page (tests drive it; humans use the visible browser). */
  page: Page;
  /** Resolves when the recording is saved (Finish clicked, stop() called, or browser closed). */
  finished: Promise<RecordResult>;
  /** Saves what was captured so far and closes the browser. */
  stop(): Promise<RecordResult>;
  /** The bundle as it stands, without stopping (no HAR or trace yet). */
  current(): Promise<Bundle>;
  /** Forgets all actions and marks and starts over at `url` (tutorial lessons). */
  restart(url: string): Promise<void>;
  /** Puts the browser window in front of the user's other windows (headed only). */
  focus(): Promise<void>;
  /** Shows (or with null hides) the coach panel above the toolbar. */
  setCoach(view: CoachView | null): Promise<void>;
}

const INJECTED = new URL("../injected/recorder.js", import.meta.url);
/** Navigation this soon after an action is attributed to that action. */
const NAV_ATTRIBUTION_MS = 2_000;

const pad = (n: number) => String(n).padStart(4, "0");

export async function startRecording(opts: RecordOptions): Promise<RecordingSession> {
  const dir = resolve(opts.outDir);
  mkdirSync(join(dir, "snapshots"), { recursive: true });
  mkdirSync(join(dir, "screenshots"), { recursive: true });
  const selectorAttribute = opts.selectorAttribute ?? "data-testid";
  const headless = opts.headless ?? false;
  // A fixed size taller than the screen pushes the bottom of the page (and the toolbar) off screen, so a headed
  // browser fills the screen instead and the bundle records the size it got.
  const fitWindow = !opts.viewport && !headless;
  let viewport = opts.viewport ?? { width: 1280, height: 800 };
  const coach = opts.coach;

  const launch: { headless: boolean; channel?: string; args?: string[] } = { headless };
  if (fitWindow) launch.args = ["--start-maximized"];
  if (opts.channel !== undefined) launch.channel = opts.channel;
  const browser: Browser = await launchBrowser(launch);
  const context: BrowserContext = await browser.newContext({
    viewport: fitWindow ? null : viewport,
    recordHar: { path: join(dir, "network.har"), content: "embed" },
    ...identityContextOptions(opts.request),
  });
  await context.tracing.start({ screenshots: true, snapshots: true });

  const actions: RecordedAction[] = [];
  const schema: FieldSchema = opts.schema ?? "custom";
  const annotations: Annotations = { schema, list: null, fields: [], nextPage: null, dedupeKey: null };
  const pendingWork: Promise<unknown>[] = [];
  let dedupeExplicit = false;
  let seq = 0;
  let startUrl = opts.url;
  let firstTitle: string | undefined;
  let ignoreNavigation = true;
  let coachView: CoachView | null = null;
  let done: Promise<RecordResult> | undefined;
  let resolveFinished!: (r: RecordResult) => void;
  let rejectFinished!: (e: unknown) => void;
  const finished = new Promise<RecordResult>((res, rej) => {
    resolveFinished = res;
    rejectFinished = rej;
  });

  const addAction = (step: RecordedStep, url: string, extra: { label?: string; dom?: string }, page: Page) => {
    seq += 1;
    const n = seq;
    const action: RecordedAction = { seq: n, at: Date.now(), url, step };
    if (extra.label) action.label = extra.label;
    if (extra.dom !== undefined) {
      action.snapshot = `snapshots/${pad(n)}.html`;
      writeFileSync(join(dir, action.snapshot), extra.dom);
    }
    action.screenshot = `screenshots/${pad(n)}.png`;
    actions.push(action);
    // Screenshot shortly after the action so it shows the action's effect; best effort.
    pendingWork.push(
      new Promise((r) => setTimeout(r, 300))
        .then(() => page.screenshot({ path: join(dir, action.screenshot!) }))
        .catch(() => {
          delete action.screenshot;
        }),
    );
    return action;
  };

  await context.addInitScript({ content: `window.__wcConfig = ${JSON.stringify({ selectorAttribute, schema })};` });
  await context.addInitScript({ content: readFileSync(INJECTED, "utf8") });

  await context.exposeBinding("__wcAction", ({ page }, payload: { step: RecordedStep; url: string; label?: string; dom?: string }) => {
    if (done) return;
    const extra: { label?: string; dom?: string } = {};
    if (payload.label) extra.label = payload.label;
    if (payload.dom !== undefined) extra.dom = payload.dom;
    // The page can tamper with what the overlay reports: one bad number must not lose the whole recording.
    const raw = { ...(payload.step as object) } as Record<string, unknown>;
    for (const k of ["offsetX", "offsetY"]) if (k in raw && !Number.isFinite(raw[k])) raw[k] = 0;
    const step = RecordedStepSchema.safeParse(raw);
    if (!step.success) return; // not something the overlay sends: ignore it
    const action = addAction(step.data, String(payload.url), extra, page);
    coach?.onAction?.(action);
  });
  await context.exposeBinding("__wcMark", async (_src, raw: { kind: MarkEvent["kind"]; value: unknown; explicit?: boolean; meta?: { sameItem?: boolean } }) => {
    const mark = {
      kind: raw.kind,
      value: raw.value,
      meta: raw.kind === "list" ? { sameItem: !!raw.meta?.sameItem } : raw.kind === "dedupeKey" ? { explicit: !!raw.explicit } : {},
    } as MarkEvent;
    const refusal = coach?.onMark ? await coach.onMark(mark, annotations) : undefined;
    if (refusal) return { rejected: refusal };
    if (mark.kind === "list") annotations.list = mark.value;
    else if (mark.kind === "nextPage") annotations.nextPage = mark.value;
    else if (mark.kind === "dedupeKey") {
      annotations.dedupeKey = mark.value || null; // "" = all values (custom schema)
      if (mark.meta.explicit) dedupeExplicit = true;
    } else if (mark.kind === "field") {
      const f = mark.value;
      annotations.fields = annotations.fields.filter((x) => x.field !== f.field).concat(f);
    }
    return { ok: true };
  });
  await context.exposeBinding("__wcState", () => ({
    marks: { list: annotations.list, fields: annotations.fields, nextPage: annotations.nextPage },
    dedupeKey: annotations.dedupeKey,
    dedupeExplicit,
    coach: coachView,
  }));
  await context.exposeBinding("__wcFinish", async () => {
    if (coach?.onFinish) {
      const refusal = await coach.onFinish(await current());
      return refusal ? { rejected: refusal } : { kept: true };
    }
    finalize("finished").catch(() => undefined); // a failure reaches `finished`
    return { saved: true };
  });
  // "Stop recording" in the toolbar: keep what was captured (status aborted) and close the browser.
  await context.exposeBinding("__wcStop", () => {
    finalize("aborted").catch(() => undefined);
  });
  await context.exposeBinding("__wcCoach", (_src, payload: { button: string }) => {
    coach?.onButton?.(payload.button);
  });

  const page = await context.newPage();

  page.on("framenavigated", (frame) => {
    if (ignoreNavigation || done || frame !== page.mainFrame()) return;
    const url = frame.url();
    const last = actions[actions.length - 1];
    if (last && last.url === url && last.step.type === "navigate") return;
    if (last && Date.now() - last.at < NAV_ATTRIBUTION_MS && (last.step.type === "click" || last.step.type === "keyUp")) {
      if (last.step.type === "click") last.step.assertedEvents = [{ type: "navigation", url }];
      return;
    }
    if (last && last.url === url) return; // reload / same-document change
    addAction({ type: "navigate", url }, url, {}, page);
  });
  page.on("close", () => {
    if (!done) finalize("aborted").catch(() => undefined);
  });

  function buildBundle(status: "finished" | "aborted", finalUrl: string, title: string, files: Bundle["files"]): Bundle {
    return Bundle.parse({
      bundleFormat: BUNDLE_FORMAT,
      createdAt: new Date().toISOString(),
      startUrl,
      finalUrl,
      title: firstTitle ?? title,
      viewport,
      browser: { name: "chromium", version: browser.version() },
      selectorAttribute,
      ...(opts.request ? { request: opts.request } : {}),
      actions,
      annotations,
      golden: goldenRecords(annotations),
      files,
      status,
    });
  }

  async function current(): Promise<Bundle> {
    let finalUrl = startUrl;
    let title = "";
    try {
      finalUrl = page.url();
      title = await page.title();
    } catch {
      /* page closed */
    }
    return buildBundle("aborted", finalUrl, title, { har: "network.har" });
  }

  async function finalize(status: "finished" | "aborted"): Promise<RecordResult> {
    if (done) return done;
    done = (async () => {
      await Promise.allSettled(pendingWork);
      let finalUrl = startUrl;
      let title = "";
      try {
        finalUrl = page.url();
        title = await page.title();
      } catch {
        /* page already closed */
      }
      const files: Bundle["files"] = { har: "network.har" };
      try {
        await context.tracing.stop({ path: join(dir, "trace.zip") });
        files.trace = "trace.zip";
      } catch {
        /* browser closed by the user */
      }
      await context.close().catch(() => undefined); // flushes network.har
      const bundle = buildBundle(status, finalUrl, title, files);
      await browser.close().catch(() => undefined);
      writeFileSync(join(dir, "bundle.json"), JSON.stringify(bundle, null, 2) + "\n");
      return { dir, bundle };
    })();
    done.then(resolveFinished, rejectFinished);
    return done;
  }

  /** The first action is the navigation we perform ourselves. */
  async function begin(url: string): Promise<void> {
    ignoreNavigation = true;
    startUrl = url;
    firstTitle = undefined;
    addAction({ type: "navigate", url }, url, {}, page);
    const start = actions[actions.length - 1]!;
    try {
      await page.goto(url, { waitUntil: "domcontentloaded" });
      firstTitle = await page.title();
      if (fitWindow) viewport = await page.evaluate(() => {
          const w = globalThis as unknown as { innerWidth: number; innerHeight: number };
          return { width: w.innerWidth, height: w.innerHeight };
        });
      start.url = page.url();
      start.snapshot = `snapshots/${pad(start.seq)}.html`;
      writeFileSync(join(dir, start.snapshot), await page.content());
    } finally {
      ignoreNavigation = false;
    }
  }

  async function restart(url: string): Promise<void> {
    actions.length = 0;
    annotations.list = null;
    annotations.fields = [];
    annotations.nextPage = null;
    annotations.dedupeKey = null;
    dedupeExplicit = false;
    await begin(url);
  }

  async function setCoach(view: CoachView | null): Promise<void> {
    coachView = view;
    await page
      .evaluate((v) => {
        const w = globalThis as unknown as { __wcCoachRender?: (v: unknown) => void };
        w.__wcCoachRender?.(v);
      }, view)
      .catch(() => undefined); // navigating: the overlay picks the view up from __wcState
  }

  const focus = () => (headless ? Promise.resolve() : bringWindowToFront(page, fitWindow ? "maximized" : "normal"));
  await begin(opts.url);
  // Opened by a background process, the window would otherwise stay behind the user's browser.
  await focus();

  return { page, finished, stop: () => finalize("aborted"), current, restart, setCoach, focus };
}

/** Golden records (raw values) for the two marked list items, or one record for a page without a list. */
export function goldenRecords(a: Annotations): Record<string, string | null>[] {
  const pageLevel = Object.fromEntries(a.fields.filter((f) => !f.inItem).map((f) => [f.field, f.rawValue]));
  const inItem = a.fields.filter((f) => f.inItem);
  if (!a.list || !inItem.length) return a.fields.length ? [pageLevel] : [];
  const records: Record<string, string | null>[] = [{ ...pageLevel }, { ...pageLevel }];
  for (const f of inItem) {
    const i = f.itemIndex ?? 0;
    records[i]![f.field] = f.rawValue;
    records[1 - i]![f.field] = f.otherItemRawValue ?? null;
  }
  return records;
}
