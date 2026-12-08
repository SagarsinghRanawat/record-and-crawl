/**
 * A recording session: opens a browser at `url`, injects the recorder/overlay, collects actions and annotations,
 * and writes a recording bundle when the user clicks "Finish recording" (or `stop()` is called).
 *
 * An optional `coach` (the guided tutorial) can watch actions, refuse marks with a message, replace "Finish recording",
 * and show its own panel above the toolbar (`setCoach`). Without a coach the recorder behaves as before.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fieldRules, readSettings, type FieldSchema, type RequestIdentity } from "@webcrawler/dsl";
import { identityContextOptions, launchBrowser } from "@webcrawler/executor";
import type { Browser, BrowserContext, Page } from "playwright";
import { bringWindowToFront } from "./window.js";
import { Bundle, BUNDLE_FORMAT, type Annotations, type FieldAnnotation, type RecordedAction, type RecordedStep } from "./bundle.js";
import { CHANNEL_BINDING, channelReader, newChannelToken, type MarkPayload } from "./channel.js";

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
  /**
   * Tests only: leaves the toolbar's shadow root open so automated tests can find and click its controls. In a real
   * Recording the root is closed, so the website's own scripts cannot reach the toolbar.
   */
  openToolbarForTests?: boolean;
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
/** Bytes as megabytes for a note, e.g. 2, 0.5, 3.14. */
const megabytes = (bytes: number) => String(Number((bytes / (1024 * 1024)).toPrecision(3)));

export async function startRecording(opts: RecordOptions): Promise<RecordingSession> {
  const settings = readSettings(); // first, so an invalid setting stops the Recording before anything is written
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

  let snapshotBytes = 0; // written to snapshots/ so far, for WEBCRAWLER_RECORDING_SNAPSHOTS_MAX_MB
  /** Writes the action's page snapshot, unless a snapshot limit says to skip it and leave a note instead. */
  const saveSnapshot = (action: RecordedAction, html: string) => {
    const bytes = Buffer.byteLength(html);
    if (bytes > settings.snapshotMaxBytes) {
      action.note = `Page snapshot skipped: ${megabytes(bytes)} MB is over WEBCRAWLER_SNAPSHOT_MAX_MB (${megabytes(settings.snapshotMaxBytes)} MB)`;
    } else if (snapshotBytes + bytes > settings.recordingSnapshotsMaxBytes) {
      action.note = `Page snapshot skipped: this Recording's snapshots reached WEBCRAWLER_RECORDING_SNAPSHOTS_MAX_MB (${megabytes(settings.recordingSnapshotsMaxBytes)} MB)`;
    } else {
      snapshotBytes += bytes;
      action.snapshot = `snapshots/${pad(action.seq)}.html`;
      writeFileSync(join(dir, action.snapshot), html);
    }
  };

  const addAction = (step: RecordedStep, url: string, extra: { label?: string; dom?: string }, page: Page) => {
    seq += 1;
    const n = seq;
    const action: RecordedAction = { seq: n, at: Date.now(), url, step };
    if (extra.label) action.label = extra.label;
    if (extra.dom !== undefined) saveSnapshot(action, extra.dom);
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

  // One checked channel (see channel.ts). The binding is set up before the toolbar script, which runs before any page
  // script and keeps its own reference to it; the configuration and the token live only in the toolbar's closure.
  const token = newChannelToken();
  const read = channelReader(token);
  await context.exposeBinding(CHANNEL_BINDING, async ({ page }, raw: unknown) => {
    const msg = read(raw);
    if (!msg) return undefined; // not from the toolbar, or not in a format it sends: ignore it
    switch (msg.kind) {
      case "action": {
        if (done) return undefined;
        const { step, url, label, dom } = msg.payload;
        const extra: { label?: string; dom?: string } = {};
        if (label) extra.label = label;
        if (dom !== undefined) extra.dom = dom;
        const action = addAction(step, url, extra, page);
        coach?.onAction?.(action);
        return undefined;
      }
      case "mark":
        return storeMark(msg.payload);
      case "state":
        return {
          marks: { list: annotations.list, fields: annotations.fields, nextPage: annotations.nextPage },
          dedupeKey: annotations.dedupeKey,
          dedupeExplicit,
          coach: coachView,
        };
      case "finish": {
        if (coach?.onFinish) {
          const refusal = await coach.onFinish(await current());
          return refusal ? { rejected: refusal } : { kept: true };
        }
        finalize("finished").catch(() => undefined); // a failure reaches `finished`
        return { saved: true };
      }
      case "stop":
        // "Stop recording" in the toolbar: keep what was captured (status aborted) and close the browser.
        finalize("aborted").catch(() => undefined);
        return undefined;
      case "coach":
        coach?.onButton?.(msg.payload.button);
        return undefined;
    }
  });
  const config = { selectorAttribute, schema, fields: fieldRules(), token, channel: CHANNEL_BINDING, openToolbar: opts.openToolbarForTests === true };
  // One script, so nothing runs between setting the configuration and the toolbar taking it off the page.
  await context.addInitScript({ content: `window.__wcConfig = ${JSON.stringify(config)};\n${readFileSync(INJECTED, "utf8")}` });

  async function storeMark(payload: MarkPayload) {
    const mark = (
      payload.kind === "list"
        ? { kind: "list", value: payload.value, meta: { sameItem: !!payload.meta?.sameItem } }
        : payload.kind === "dedupeKey"
          ? { kind: "dedupeKey", value: payload.value, meta: { explicit: !!payload.explicit } }
          : { kind: payload.kind, value: payload.value, meta: {} }
    ) as MarkEvent;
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
  }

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
      saveSnapshot(start, await page.content());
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
    // Only a nudge goes into the page: the toolbar fetches the view over the channel, so page scripts never see it.
    await page
      .evaluate(() => {
        const w = globalThis as unknown as { __wcCoachRefresh?: () => void };
        w.__wcCoachRefresh?.();
      })
      .catch(() => undefined); // navigating: the overlay fetches the view when it loads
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
