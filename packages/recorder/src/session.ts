/**
 * A recording session: opens a browser at `url`, injects the recorder/overlay, collects actions and annotations,
 * and saves the Recording in its Recording folder when the user clicks "Finish recording" (or `stop()` is called).
 *
 * An optional `coach` (the guided tutorial) can watch actions, refuse marks with a message, replace "Finish recording",
 * and show its own panel above the toolbar (`setCoach`). Without a coach the recorder behaves as before.
 */
import { setTimeout as sleep } from "node:timers/promises";
import { readFileSync } from "node:fs";
import { assertNever, fieldRules, type FieldSchema, type RequestIdentity } from "@webcrawler/dsl";
import { readSettings, type Settings } from "@webcrawler/settings";
import { bringWindowToFront, identityContextOptions, launchBrowser } from "@webcrawler/executor";
import type { Browser, BrowserContext, Frame, Page } from "playwright";
import {
  openRecordingFolder,
  type RecordingFolder,
  Recording,
  RECORDING_FORMAT,
  type Annotations,
  type FieldAnnotation,
  type RecordedAction,
  type RecordedStep,
} from "@webcrawler/recordings";
import { z } from "zod";
import { checkAgentMark, toToolbarRequest, websiteOf, type AgentMark, type AgentMarkResult } from "./agent-marks.js";
import { CHANNEL_NAME, channelReader, newChannelToken, type MarkPayload, type PageMessage } from "./channel.js";
import { openToolbarWorld, type ToolbarWorld } from "./world.js";

export interface RecordingOptions {
  url: string;
  /** Recording folder (created if missing). */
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
  /** User-Agent and extra headers sent to the site (kept in the Recording, so Replays send them too). */
  request?: RequestIdentity;
  /**
   * Tests only: leaves the toolbar's shadow root open so automated tests can find and click its controls. In a real
   * Recording the root is closed, so the website's own scripts cannot reach the toolbar.
   */
  openToolbarForTests?: boolean;
  /**
   * Asks the person whether an agent may mark a Next-page control that leads to another website. The answer has to come
   * from the person, never from the agent. Without it, such a mark is refused.
   */
  approveOtherWebsite?: (move: { from: string; to: string }) => Promise<boolean>;
}

export interface RecordingResult {
  dir: string;
  recording: Recording;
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
  onFinish?(recording: Recording): string | undefined | Promise<string | undefined>;
  /** A coach panel button was clicked. */
  onButton?(id: string): void;
}

export interface RecordingSession {
  /** The recorded page (tests drive it; humans use the visible browser). */
  page: Page;
  /** Resolves when the recording is saved (Finish clicked, stop() called, or browser closed). */
  finished: Promise<RecordingResult>;
  /** Saves what was captured so far, as a Recording that was stopped early, and closes the browser. */
  stop(): Promise<RecordingResult>;
  /** Saves the Recording as finished and closes the browser, as the toolbar's "Finish recording" does. */
  finish(): Promise<RecordingResult>;
  /** The Recording as it stands, without stopping (no HAR or trace yet). */
  current(): Promise<Recording>;
  /** Forgets all actions and marks and starts over at `url` (tutorial lessons). */
  restart(url: string): Promise<void>;
  /** Puts the browser window in front of the user's other windows (headed only). */
  focus(): Promise<void>;
  /** Shows (or with null hides) the coach panel above the toolbar. */
  setCoach(view: CoachView | null): Promise<void>;
  /**
   * Makes a mark for an agent, as if a person had clicked: same code, same highlight, same saved mark. It is checked
   * against the page first, and nothing is kept when a check fails. `page`: default the recorded page; or a pop-up.
   */
  mark(request: AgentMark, page?: Page): Promise<AgentMarkResult>;
}

const INJECTED = new URL("../injected/recorder.js", import.meta.url);
/** Navigation this soon after an action is attributed to that action. */
const NAV_ATTRIBUTION_MS = 2_000;
/** A screenshot can wait forever on some pages, such as a PDF shown in the browser: the Recording must still save. */
const SCREENSHOT_TIMEOUT_MS = 5_000;
/** How long saving waits for the network log before the browser is closed anyway. */
const CONTEXT_CLOSE_TIMEOUT_MS = 10_000;

/** Bytes as megabytes for a note, e.g. 2, 0.5, 3.14. */
const megabytes = (bytes: number) => String(Number((bytes / (1024 * 1024)).toPrecision(3)));

const Viewport = z.object({ width: z.int(), height: z.int() });
type Viewport = z.infer<typeof Viewport>;
type RecordingStatus = "finished" | "aborted";
type ActionMessage = Extract<PageMessage, { kind: "action" }>["payload"];

/** Everything one Recording keeps while it runs. */
interface Session {
  opts: RecordingOptions;
  settings: Settings;
  folder: RecordingFolder;
  browser: Browser;
  context: BrowserContext;
  page: Page;
  world: ToolbarWorld;
  headless: boolean;
  fitWindow: boolean;
  viewport: Viewport;
  selectorAttribute: string;
  /** Set while an agent's mark is being made: checks it against the page, and returns why it must not be kept. */
  checkMark: ((mark: MarkEvent) => Promise<string | undefined>) | undefined;
  actions: RecordedAction[];
  annotations: Annotations;
  pendingWork: Promise<unknown>[];
  dedupeExplicit: boolean;
  seq: number;
  startUrl: string;
  firstTitle: string | undefined;
  ignoreNavigation: boolean;
  coachView: CoachView | null;
  snapshotBytes: number; // written to snapshots/ so far, for WEBCRAWLER_RECORDING_SNAPSHOTS_MAX_MB
  done: Promise<RecordingResult> | undefined;
  settle: { resolve: (r: RecordingResult) => void; reject: (e: unknown) => void };
}

/** Where an action came from: the page's URL at that moment, what the toolbar sent along, and the page itself. */
interface ActionOrigin {
  url: string;
  extra: { label?: string; dom?: string };
  page: Page;
}

export async function startRecording(opts: RecordingOptions): Promise<RecordingSession> {
  const settings = readSettings(); // first, so an invalid setting stops the Recording before anything is written
  const folder = openRecordingFolder(opts.outDir);
  folder.prepareForCapture();
  const headless = opts.headless ?? false;
  // A fixed size taller than the screen pushes the bottom of the page (and the toolbar) off screen, so a headed
  // browser fills the screen instead and the Recording records the size it got.
  const fitWindow = !opts.viewport && !headless;
  const viewport = opts.viewport ?? { width: 1280, height: 800 };

  const browser = await launchForRecording({ headless, fitWindow, channel: opts.channel });
  const context = await newRecordingContext({ browser, folder, request: opts.request, viewport: fitWindow ? null : viewport });
  await context.tracing.start({ screenshots: true, snapshots: true });

  let settle!: Session["settle"];
  const finished = new Promise<RecordingResult>((resolve, reject) => {
    settle = { resolve, reject };
  });
  const selectorAttribute = opts.selectorAttribute ?? "data-testid";
  const schema: FieldSchema = opts.schema ?? "custom";

  const started: { session?: Session } = {};
  // A message before the session exists (the blank first page) is not from a page the person uses: ignore it.
  const agentChoosesSelectors = folder.metadata()?.agent !== undefined;
  const world = installToolbar(context, { opts, selectorAttribute, schema, agentChoosesSelectors }, async (page, msg) =>
    started.session ? handleChannelMessage(started.session, page, msg) : undefined,
  );

  const page = await context.newPage();
  await world.attach(page); // before the first address opens, so the toolbar is there from the start
  const browserParts = { browser, context, page, world, headless, fitWindow, viewport };
  const session = newSession({ opts, settings, folder, selectorAttribute, schema, settle, ...browserParts });
  started.session = session;
  page.on("framenavigated", (frame) => onFrameNavigated(session, frame));
  page.on("close", () => {
    if (!session.done) finalize(session, "aborted").catch(() => undefined); // finalize reports its own failure through `finished`
  });

  await begin(session, opts.url);
  // Opened by a background process, the window would otherwise stay behind the user's browser.
  await focus(session);

  return sessionHandle(session, finished);
}

function sessionHandle(session: Session, finished: Promise<RecordingResult>): RecordingSession {
  return {
    page: session.page,
    finished,
    stop: () => finalize(session, "aborted"),
    finish: () => finalize(session, "finished"),
    current: () => current(session),
    restart: (url) => restart(session, url),
    setCoach: (view) => setCoach(session, view),
    focus: () => focus(session),
    mark: (request, markedPage) => markForAgent(session, request, markedPage ?? session.page),
  };
}

/** Puts the toolbar on every page of the Recording, in a world the website cannot reach, with its one checked channel. */
function installToolbar(
  context: BrowserContext,
  toolbar: { opts: RecordingOptions; selectorAttribute: string; schema: FieldSchema; agentChoosesSelectors: boolean },
  onMessage: (page: Page, msg: PageMessage | undefined) => Promise<unknown>,
): ToolbarWorld {
  const token = newChannelToken();
  const read = channelReader(token);
  const { selectorAttribute, schema, agentChoosesSelectors, opts } = toolbar;
  const openToolbar = opts.openToolbarForTests === true;
  const config = { selectorAttribute, schema, agentChoosesSelectors, fields: fieldRules(), token, channel: CHANNEL_NAME, openToolbar };
  const script = `window.__wcConfig = ${JSON.stringify(config)};\n${readFileSync(INJECTED, "utf8")}`;
  return openToolbarWorld(context, { script, onMessage: (page, raw) => onMessage(page, read(raw)) });
}

type SessionStart = Pick<
  Session,
  "opts" | "settings" | "folder" | "browser" | "context" | "page" | "world" | "headless" | "fitWindow" | "viewport" | "selectorAttribute" | "settle"
> & { schema: FieldSchema };

function newSession(start: SessionStart): Session {
  const { schema, ...given } = start;
  return {
    ...given,
    checkMark: undefined,
    actions: [],
    annotations: { schema, list: null, fields: [], nextPage: null, dedupeKey: null },
    pendingWork: [],
    dedupeExplicit: false,
    seq: 0,
    startUrl: start.opts.url,
    firstTitle: undefined,
    ignoreNavigation: true,
    coachView: null,
    snapshotBytes: 0,
    done: undefined,
  };
}

async function launchForRecording(launch: { headless: boolean; fitWindow: boolean; channel: string | undefined }): Promise<Browser> {
  const browserOptions: { headless: boolean; channel?: string; args?: string[] } = { headless: launch.headless };
  if (launch.fitWindow) browserOptions.args = ["--start-maximized"];
  if (launch.channel !== undefined) browserOptions.channel = launch.channel;
  return launchBrowser(browserOptions);
}

async function newRecordingContext(contextOpts: {
  browser: Browser;
  folder: RecordingFolder;
  request: RequestIdentity | undefined;
  viewport: Viewport | null;
}): Promise<BrowserContext> {
  return contextOpts.browser.newContext({
    viewport: contextOpts.viewport,
    recordHar: { path: contextOpts.folder.har.file, content: "embed" },
    ...identityContextOptions(contextOpts.request),
  });
}

/** Handles one message from the toolbar; `msg` is undefined when the channel rejected what the page sent. */
async function handleChannelMessage(s: Session, page: Page, msg: PageMessage | undefined) {
  if (!msg) return undefined; // not from the toolbar, or not in a format it sends: ignore it
  switch (msg.kind) {
    case "action":
      return recordToolbarAction(s, page, msg.payload);
    case "mark":
      return storeMark(s, msg.payload);
    case "state":
      return toolbarState(s);
    case "finish":
      return finishFromToolbar(s);
    case "stop":
      // "Stop recording" in the toolbar: keep what was captured (status aborted) and close the browser.
      finalize(s, "aborted").catch(() => undefined); // finalize reports its own failure through `finished`
      return undefined;
    case "coach":
      s.opts.coach?.onButton?.(msg.payload.button);
      return undefined;
    default:
      return assertNever(msg);
  }
}

function recordToolbarAction(s: Session, page: Page, payload: ActionMessage): undefined {
  if (s.done) return undefined;
  const { step, url, label, dom } = payload;
  const extra: { label?: string; dom?: string } = {};
  if (label) extra.label = label;
  if (dom !== undefined) extra.dom = dom;
  const action = addAction(s, step, { url, extra, page });
  s.opts.coach?.onAction?.(action);
  return undefined;
}

function toolbarState(s: Session) {
  return {
    marks: { list: s.annotations.list, fields: s.annotations.fields, nextPage: s.annotations.nextPage },
    dedupeKey: s.annotations.dedupeKey,
    dedupeExplicit: s.dedupeExplicit,
    coach: s.coachView,
  };
}

async function finishFromToolbar(s: Session) {
  if (s.opts.coach?.onFinish) {
    const refusal = await s.opts.coach.onFinish(await current(s));
    return refusal ? { rejected: refusal } : { kept: true };
  }
  finalize(s, "finished").catch(() => undefined); // a failure reaches `finished`
  return { saved: true };
}

function toMarkEvent(payload: MarkPayload): MarkEvent {
  switch (payload.kind) {
    case "list":
      return { kind: "list", value: payload.value, meta: { sameItem: !!payload.meta?.sameItem } };
    case "dedupeKey":
      return { kind: "dedupeKey", value: payload.value, meta: { explicit: !!payload.explicit } };
    case "field":
      return { kind: "field", value: payload.value, meta: {} };
    case "nextPage":
      return { kind: "nextPage", value: payload.value, meta: {} };
  }
}

function applyMark(s: Session, mark: MarkEvent): void {
  switch (mark.kind) {
    case "list":
      s.annotations.list = mark.value;
      return;
    case "nextPage":
      s.annotations.nextPage = mark.value;
      return;
    case "dedupeKey":
      s.annotations.dedupeKey = mark.value || null; // "" = all values (custom schema)
      if (mark.meta.explicit) s.dedupeExplicit = true;
      return;
    case "field": {
      const f = mark.value;
      s.annotations.fields = s.annotations.fields.filter((x) => x.field !== f.field).concat(f);
      return;
    }
    default:
      assertNever(mark);
  }
}

async function storeMark(s: Session, payload: MarkPayload) {
  const mark = toMarkEvent(payload);
  const refusal = (await s.checkMark?.(mark)) ?? (await s.opts.coach?.onMark?.(mark, s.annotations));
  if (refusal) return { rejected: refusal };
  applyMark(s, mark);
  return { ok: true };
}

async function markForAgent(s: Session, request: AgentMark, page: Page): Promise<AgentMarkResult> {
  if (s.done) return { ok: false, reason: "the Recording has ended" };
  if (s.checkMark) return { ok: false, reason: "another mark is still being made" };
  let kept: AgentMarkResult = { ok: false, reason: "the toolbar made no mark" };
  s.checkMark = async (mark) => {
    if (mark.kind !== request.kind) return undefined; // the dedupe key the toolbar picks after a Field
    const checked = await checkAgentMark(mark, { request, inspect: (look) => s.world.ask(page, "inspect", look) });
    if (!checked.ok) return checked.reason;
    const refusal = await otherWebsiteRefusal(s, checked.leadsTo, page);
    if (!refusal) kept = checked;
    return refusal;
  };
  try {
    const made = z.object({ error: z.string().optional() }).parse(await s.world.ask(page, "agentMark", toToolbarRequest(request)));
    return made.error ? { ok: false, reason: made.error } : kept;
  } catch (e) {
    return { ok: false, reason: (e as Error).message }; // the page is loading or has moved on, or it broke the toolbar's code
  } finally {
    s.checkMark = undefined;
  }
}

/** Why a Next-page control that leads to `leadsTo` must not be kept: it leaves the website and the person has not allowed it. */
async function otherWebsiteRefusal(s: Session, leadsTo: string | null | undefined, page: Page): Promise<string | undefined> {
  if (!leadsTo) return undefined;
  const move = { from: websiteOf(page.url()), to: websiteOf(leadsTo) };
  if (move.from === move.to || (await s.opts.approveOtherWebsite?.(move))) return undefined;
  return `this control leads to another website (${move.to}), and the person has not approved leaving ${move.from}`;
}

/** Writes the action's page snapshot, unless a snapshot limit says to skip it and leave a note instead. */
function saveSnapshot(s: Session, action: RecordedAction, html: string): void {
  const bytes = Buffer.byteLength(html);
  const { snapshotMaxBytes, recordingSnapshotsMaxBytes } = s.settings;
  if (bytes > snapshotMaxBytes) {
    action.note = `Page snapshot skipped: ${megabytes(bytes)} MB is over WEBCRAWLER_SNAPSHOT_MAX_MB (${megabytes(snapshotMaxBytes)} MB)`;
    return;
  }
  if (s.snapshotBytes + bytes > recordingSnapshotsMaxBytes) {
    action.note = `Page snapshot skipped: this Recording's snapshots reached WEBCRAWLER_RECORDING_SNAPSHOTS_MAX_MB (${megabytes(recordingSnapshotsMaxBytes)} MB)`;
    return;
  }
  s.snapshotBytes += bytes;
  action.snapshot = s.folder.saveSnapshot(action.seq, html);
}

function addAction(s: Session, step: RecordedStep, origin: ActionOrigin): RecordedAction {
  s.seq += 1;
  const n = s.seq;
  const action: RecordedAction = { seq: n, at: Date.now(), url: origin.url, step };
  if (origin.extra.label) action.label = origin.extra.label;
  if (origin.extra.dom !== undefined) saveSnapshot(s, action, origin.extra.dom);
  const screenshot = s.folder.screenshot(n);
  action.screenshot = screenshot.path;
  s.actions.push(action);
  // Screenshot shortly after the action so it shows the action's effect; best effort.
  s.pendingWork.push(
    new Promise((r) => setTimeout(r, 300))
      .then(() => origin.page.screenshot({ path: screenshot.file, timeout: SCREENSHOT_TIMEOUT_MS }))
      .catch(() => {
        delete action.screenshot;
      }),
  );
  return action;
}

function onFrameNavigated(s: Session, frame: Frame): void {
  if (s.ignoreNavigation || s.done || frame !== s.page.mainFrame()) return;
  const url = frame.url();
  const last = s.actions[s.actions.length - 1];
  if (last && last.url === url && last.step.type === "navigate") return;
  if (last && Date.now() - last.at < NAV_ATTRIBUTION_MS && (last.step.type === "click" || last.step.type === "keyUp")) {
    if (last.step.type === "click") last.step.assertedEvents = [{ type: "navigation", url }];
    return;
  }
  if (last && last.url === url) return; // reload / same-document change
  addAction(s, { type: "navigate", url }, { url, extra: {}, page: s.page });
}

function buildRecording(s: Session, status: RecordingStatus, end: { finalUrl: string; title: string; files: Recording["files"] }): Recording {
  return Recording.parse({
    bundleFormat: RECORDING_FORMAT,
    createdAt: new Date().toISOString(),
    startUrl: s.startUrl,
    finalUrl: end.finalUrl,
    title: s.firstTitle ?? end.title,
    viewport: s.viewport,
    browser: { name: "chromium", version: s.browser.version() },
    selectorAttribute: s.selectorAttribute,
    ...(s.opts.request ? { request: s.opts.request } : {}),
    actions: s.actions,
    annotations: s.annotations,
    golden: goldenItems(s.annotations),
    files: end.files,
    status,
  });
}

async function pageUrlAndTitle(s: Session): Promise<{ finalUrl: string; title: string }> {
  let finalUrl = s.startUrl;
  let title = "";
  try {
    finalUrl = s.page.url();
    title = await s.page.title();
  } catch {
    // the page is already closed: keep what was read so far
  }
  return { finalUrl, title };
}

async function current(s: Session): Promise<Recording> {
  const { finalUrl, title } = await pageUrlAndTitle(s);
  return buildRecording(s, "aborted", { finalUrl, title, files: { har: s.folder.har.path } });
}

async function stopTrace(s: Session, files: Recording["files"]): Promise<void> {
  try {
    await s.context.tracing.stop({ path: s.folder.trace.file });
    files.trace = s.folder.trace.path;
  } catch {
    /* browser closed by the user */
  }
}

async function finalize(s: Session, status: RecordingStatus): Promise<RecordingResult> {
  if (s.done) return s.done;
  s.done = (async () => {
    await Promise.allSettled(s.pendingWork);
    const { finalUrl, title } = await pageUrlAndTitle(s);
    const files: Recording["files"] = { har: s.folder.har.path };
    await stopTrace(s, files);
    // Flushes network.har. It can wait forever on a response that never ends, such as a PDF shown in the browser.
    await Promise.race([s.context.close().catch(() => undefined), sleep(CONTEXT_CLOSE_TIMEOUT_MS)]);
    const recording = buildRecording(s, status, { finalUrl, title, files });
    await s.browser.close().catch(() => undefined); // already closed
    s.folder.saveRecording(recording);
    return { dir: s.folder.dir, recording };
  })();
  s.done.then(s.settle.resolve, s.settle.reject);
  return s.done;
}

/** The first action is the navigation we perform ourselves. */
async function begin(s: Session, url: string): Promise<void> {
  s.ignoreNavigation = true;
  s.startUrl = url;
  s.firstTitle = undefined;
  const start = addAction(s, { type: "navigate", url }, { url, extra: {}, page: s.page });
  try {
    await s.page.goto(url, { waitUntil: "domcontentloaded" });
    s.firstTitle = await s.page.title();
    if (s.fitWindow) s.viewport = Viewport.parse(await s.world.ask(s.page, "viewport"));
    start.url = s.page.url();
    saveSnapshot(s, start, await s.page.content());
  } finally {
    s.ignoreNavigation = false;
  }
}

async function restart(s: Session, url: string): Promise<void> {
  s.actions.length = 0;
  s.annotations.list = null;
  s.annotations.fields = [];
  s.annotations.nextPage = null;
  s.annotations.dedupeKey = null;
  s.dedupeExplicit = false;
  await begin(s, url);
}

async function setCoach(s: Session, view: CoachView | null): Promise<void> {
  s.coachView = view;
  await s.world
    .ask(s.page, "refreshCoach")
    .catch(() => undefined); // navigating: the overlay fetches the view when it loads
}

function focus(s: Session): Promise<void> {
  return s.headless ? Promise.resolve() : bringWindowToFront(s.page, s.fitWindow ? "maximized" : "normal");
}

/**
 * Golden Items (raw values) for the two marked List items, or one Item for a page without a List. A value of the other item
 * that is not known is left out.
 */
export function goldenItems(a: Annotations): Record<string, string | null>[] {
  const pageLevel = Object.fromEntries(a.fields.filter((f) => !f.inItem).map((f) => [f.field, f.rawValue]));
  const inItem = a.fields.filter((f) => f.inItem);
  if (!a.list || !inItem.length) return a.fields.length ? [pageLevel] : [];
  const items: Record<string, string | null>[] = [{ ...pageLevel }, { ...pageLevel }];
  for (const f of inItem) {
    const i = f.itemIndex ?? 0;
    items[i]![f.field] = f.rawValue;
    if (f.otherItemRawValue !== undefined) items[1 - i]![f.field] = f.otherItemRawValue;
  }
  return items;
}
