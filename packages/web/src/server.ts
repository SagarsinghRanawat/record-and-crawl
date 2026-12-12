/**
 * Local demo web server (`npm start`): a home page to start a Recording for a URL, or the guided tutorial, and a list
 * of saved Recordings with their Unattended test result, a full Replay and delete.
 *
 * Everything runs on this computer: the Recording browser opens as a normal window next to the home page. One job at a
 * time, kept by the job runner (`jobs.ts`); the routes here only call it. It listens on 127.0.0.1 only and accepts only JSON POSTs (a page on another site cannot send those without a
 * CORS preflight, which this server never answers). It is a demo, not a service to expose on a network.
 *
 * Recording folders (under `recordingsDir`) are created, read, listed, tested and replayed through the recordings
 * package, which knows their layout and words every Unattended test and Replay the same way as the CLI.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { startTutorial } from "@webcrawler/tutorial";
import {
  parseRequestIdentity,
  type Workflow,
  type RequestIdentity,
} from "@webcrawler/dsl";
import { startFixtureSite, type FixtureSite } from "@webcrawler/fixture-site";
import { startRecording } from "@webcrawler/recorder";
import {
  createRecordingFolder,
  describeReplay,
  findRecording,
  listRecordings,
  RecordingFolderError,
  type RecordingFolder,
  replayRecording,
  type ReplayRecordingOptions,
  type ReplayResult,
  type ReplaySummary,
  runUnattendedTest,
  type UnattendedTestResult,
} from "@webcrawler/recordings";
import type { Page } from "playwright";
import { createJobRunner, type Job, type JobContext, JobRefused, type JobRunner } from "./jobs.js";

export type { Job } from "./jobs.js";

export interface WebServerOptions {
  /** Default 4310. 0 picks a free port. */
  port?: number;
  /** Where recordings are saved. Default: ./recordings */
  recordingsDir?: string;
  /** Run the Recording browser without a window (tests). */
  headless?: boolean;
  channel?: string;
  /** Items kept by a full Replay. Default 500. */
  maxReplayItems?: number;
  /** Tests only: keeps the recorder toolbar reachable by automated tests (see RecordingOptions.openToolbarForTests). */
  openToolbarForTests?: boolean;
}

export interface RecordingSummary {
  id: string;
  /** The folder's Recording file cannot be read: only `id` and `problems` are given, and nothing can be done with it but delete it. */
  broken?: boolean;
  url?: string;
  country?: string;
  source?: string;
  /** Field schema: custom keys or the filings preset (ADR 0002). */
  schema?: "custom" | "filings";
  createdAt?: string;
  status?: "finished" | "aborted";
  fields?: string[];
  listCount?: number;
  nextPage?: boolean;
  check?: UnattendedTestResult;
  replay?: ReplayResult;
  hasWorkflow: boolean;
  /** The same as `hasWorkflow`, kept so scripts that read the old field keep working. */
  hasFlow: boolean;
  /** User-Agent and extra headers every Replay sends. */
  request?: RequestIdentity;
  /** Files in the Recording folder that could not be read, in plain words. */
  problems?: string[];
}

export interface WebServer {
  url: string;
  /** The local practice site's start page (the form offers it as an example URL). */
  practiceUrl: string;
  close(): Promise<void>;
  /** The current job, if any (the finished one stays until the next starts). */
  job(): Job | null;
  /** The browser page of the running recording or tutorial (tests drive it). */
  activePage(): Page | undefined;
}

const PUBLIC = new URL("../public/", import.meta.url);

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** What every handler shares: where Recordings live, how browsers open, the Practice site and the job runner. */
interface ServerContext {
  recordingsDir: string;
  headless: boolean;
  opts: WebServerOptions;
  practice: FixtureSite;
  jobs: JobRunner;
}

/** What a response says: its status, a body (text or JSON) and, for text, the content type. */
interface Reply {
  status: number;
  body: unknown;
  type?: string;
}

/** What the Recording form asks for, checked. */
interface RecordForm {
  url: string;
  country: string;
  source: string;
  schema: "custom" | "filings";
  request: RequestIdentity | undefined;
}

type JobUpdate = Parameters<JobContext["update"]>[0];
type RecordingEntry = ReturnType<typeof listRecordings>[number];

const ITEMS_ROUTE = /^\/api\/recordings\/([^/]+)\/(?:items|records)$/;
const REPLAY_ROUTE = /^\/api\/recordings\/([^/]+)\/replay$/;
const IDENTITY_ROUTE = /^\/api\/recordings\/([^/]+)\/request$/;
const DELETE_ROUTE = /^\/api\/recordings\/([^/]+)\/delete$/;

const OPEN_MESSAGES: Record<"filings" | "custom", string> = {
  filings:
    "A browser window opened. Click through to the list, then use the toolbar: mark two list items, each field and the next page, then press “Finish recording”.",
  custom:
    "A browser window opened. Click through to the page you want. For a list, “Mark list items” first; then “Mark field” on each value and give it a key. Press “Finish recording” when done.",
};

/** The Recording folder name in an address segment; a malformed percent-escape is the caller's mistake (400). */
function idFrom(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    throw new HttpError(
      400,
      "This address is malformed: it has a broken percent-escape.",
    );
  }
}

function folderFor(ctx: ServerContext, id: string): RecordingFolder {
  const found = findRecording(ctx.recordingsDir, id);
  if (!found) throw new HttpError(404, "No such recording.");
  return found;
}

// ── Jobs ──────────────────────────────────────────────────────────────────

/** The identity typed in a form: a User-Agent and "Name: value" header lines. */
function identityFrom(
  body: Record<string, unknown>,
): RequestIdentity | undefined {
  const parsed = parseRequestIdentity(
    String(body.userAgent ?? ""),
    String(body.headers ?? ""),
  );
  if (!parsed.ok) throw new HttpError(400, parsed.error);
  return parsed.identity;
}

function parseRecordForm(body: Record<string, unknown>): RecordForm {
  const url = String(body.url ?? "").trim();
  let host: string;
  try {
    const u = new URL(url);
    if (!/^https?:$/.test(u.protocol)) throw new Error();
    host = u.hostname.replace(/^www\./, "");
  } catch {
    // not a URL, or not http(s): the same answer for both
    throw new HttpError(
      400,
      "Enter a full web address, starting with http:// or https://.",
    );
  }
  // Optional: the market is passed on as given (the Recording folder defaults an empty one), source to the site's host.
  const country = String(body.country ?? "")
    .trim()
    .toUpperCase();
  const source = String(body.source ?? "").trim() || host.slice(0, 60);
  const schema = body.schema === "filings" ? "filings" : "custom";
  if (country && !/^[A-Z]{2}$/.test(country))
    throw new HttpError(
      400,
      "Market must be a two-letter country code, like GB, or left empty.",
    );
  if (source.length > 60)
    throw new HttpError(400, "Keep the source name under 60 characters.");
  return { url, country, source, schema, request: identityFrom(body) };
}

function recordingStartOptions(
  ctx: ServerContext,
  folder: RecordingFolder,
  form: RecordForm,
): Parameters<typeof startRecording>[0] {
  const start: Parameters<typeof startRecording>[0] = {
    url: form.url,
    outDir: folder.dir,
    headless: ctx.headless,
    schema: form.schema,
  };
  if (ctx.opts.channel) start.channel = ctx.opts.channel;
  if (form.request) start.request = form.request;
  if (ctx.opts.openToolbarForTests) start.openToolbarForTests = true;
  return start;
}

function checkOutcome(check: ReplaySummary): JobUpdate {
  if (check.ok)
    return {
      phase: "done",
      message: [
        "Recorded. The Unattended test replayed it on its own:",
        ...describeReplay(check),
      ].join("\n"),
    };
  return {
    phase: "failed",
    message: [
      "Saved, but the Unattended test failed:",
      ...describeReplay(check),
      "Try recording again, or do the tutorial first.",
    ].join("\n"),
  };
}

/** The Unattended test after a finished Recording. */
async function runRecordCheck(
  ctx: ServerContext,
  folder: RecordingFolder,
  { update, attach }: JobContext,
): Promise<void> {
  update({
    phase: "checking",
    message:
      "Unattended test: the crawler is replaying your Recording on its own, in a hidden browser…",
  });
  // Compiles the Workflow once, with this market and source, and keeps it with the result.
  // Hidden, the way a scheduled Replay runs. Stop ends it.
  const stopTest = new AbortController();
  const options: ReplayRecordingOptions = {
    signal: stopTest.signal,
    onProgress: ({ page, items }) =>
      update({
        message: `Unattended test: page ${page} · ${items} Items found…`,
      }),
  };
  if (ctx.opts.channel) options.channel = ctx.opts.channel;
  const check = await attach(
    { stop: () => stopTest.abort() },
    runUnattendedTest(folder, options),
  );
  update(checkOutcome(check));
}

async function runRecordJob(
  ctx: ServerContext,
  form: RecordForm,
  job: JobContext,
): Promise<void> {
  const { update, attach } = job;
  // Before the first await, so the folder exists (and the job names it) by the time start returns.
  const folder = createRecordingFolder(ctx.recordingsDir, {
    url: form.url,
    market: form.country,
    source: form.source,
    schema: form.schema,
  });
  update({ id: folder.id });
  const recording = await startRecording(
    recordingStartOptions(ctx, folder, form),
  );
  update({ message: OPEN_MESSAGES[form.schema] });
  const { recording: made } = await attach(recording, recording.finished);
  if (made.status !== "finished") {
    update({
      phase: "failed",
      message:
        "Stopped before “Finish recording”. What was recorded so far is kept: delete it below if you do not need it.",
    });
    return;
  }
  await runRecordCheck(ctx, folder, job);
}

function startRecordJob(ctx: ServerContext, body: Record<string, unknown>) {
  const form = parseRecordForm(body);
  const { country, source } = form;
  ctx.jobs.start(
    {
      kind: "record",
      title: country
        ? `Recording ${source} (${country})`
        : `Recording ${source}`,
      phase: "running",
      message: "Opening the browser…",
    },
    (job) => runRecordJob(ctx, form, job),
  );
}

function startTutorialJob(ctx: ServerContext) {
  ctx.jobs.start(
    {
      kind: "tutorial",
      title: "Recorder tutorial",
      phase: "running",
      message: "Opening the tutorial…",
    },
    async ({ update, attach }) => {
      const t: Parameters<typeof startTutorial>[0] = {
        siteUrl: ctx.practice.url,
        outDir: mkdtempSync(join(tmpdir(), "webcrawler-tutorial-")),
        headless: ctx.headless,
      };
      if (ctx.opts.channel) t.channel = ctx.opts.channel;
      if (ctx.opts.openToolbarForTests) t.openToolbarForTests = true;
      const tutorial = await startTutorial(t);
      update({
        message:
          "The tutorial is open in a browser window: follow the yellow panel. Close that window to stop.",
      });
      // Stopping closes its window, which ends the tutorial as stopped.
      const summary = await attach(
        {
          stop: () => tutorial.page.close(),
          focus: () => tutorial.focus(),
          page: tutorial.page,
        },
        tutorial.done,
      );
      const all = summary.completed.length === summary.total;
      update({
        phase: all ? "done" : "failed",
        message: `Tutorial ${all ? "complete" : "stopped"}: ${summary.completed.length} of ${summary.total} lessons done.`,
      });
    },
  );
}

function replayableWorkflow(folder: RecordingFolder): Workflow {
  let workflow: Workflow | undefined;
  try {
    workflow = folder.workflow();
  } catch {
    // corrupt: reported in the list
  }
  if (!workflow)
    throw new HttpError(
      400,
      "This Recording has no valid Workflow to replay.",
    );
  return workflow;
}

function replayOptions(
  ctx: ServerContext,
  watch: boolean,
  { update }: JobContext,
): ReplayRecordingOptions {
  const replayOpts: ReplayRecordingOptions = {
    // Watch: a visible window (unless the server itself runs headless, as in tests).
    headless: !watch || ctx.headless,
    watch,
    maxItems: ctx.opts.maxReplayItems ?? 500,
    onProgress: ({ page, items }) =>
      update({
        message: `${watch ? "Watching" : "Replaying"}: page ${page} · ${items} Items…`,
      }),
  };
  if (ctx.opts.channel) replayOpts.channel = ctx.opts.channel;
  return replayOpts;
}

/** Replays a Recording folder's Workflow: hidden and fast, or (watch) in a visible window, slowed down with highlights. */
function startReplayJob(ctx: ServerContext, id: string, watch: boolean) {
  const recordingFolder = folderFor(ctx, id);
  const workflow = replayableWorkflow(recordingFolder);
  const title = `${watch ? "Watching" : "Replaying"} ${workflow.title}`;
  const message = watch
    ? "Opening a browser window: watch the crawler click through and read each entry…"
    : "Starting a hidden browser…";
  ctx.jobs.start(
    { kind: "replay", id, title, phase: "replaying", message },
    async (job) => {
      const abort = new AbortController();
      const replayOpts = { ...replayOptions(ctx, watch, job), signal: abort.signal };
      // Keeps the Items and the result in the Recording folder.
      const summary = await job.attach(
        { stop: () => abort.abort() },
        replayRecording(recordingFolder, replayOpts),
      );
      job.update({
        phase: summary.ok ? "done" : "failed",
        message: describeReplay(summary).join("\n"),
      });
    },
  );
}

function refuseIfInUse(ctx: ServerContext, id: string) {
  if (ctx.jobs.inUse(id))
    throw new HttpError(
      409,
      "This recording is in use. Stop it or wait for it to finish first.",
    );
}

/** Changes what an existing Recording's Replays send: its Request identity, in its Workflow and its Recording. */
function setIdentity(
  ctx: ServerContext,
  id: string,
  body: Record<string, unknown>,
) {
  const recordingFolder = folderFor(ctx, id);
  refuseIfInUse(ctx, id);
  const request = identityFrom(body);
  try {
    recordingFolder.setRequestIdentity(request);
  } catch (e) {
    if (e instanceof RecordingFolderError)
      throw new HttpError(
        400,
        "These headers would make the Workflow invalid.",
      );
    throw e;
  }
  return listSummaries(ctx.recordingsDir).find((r) => r.id === id);
}

/** Deletes a recording folder from disk (not while a job is using it). */
function deleteRecording(ctx: ServerContext, id: string) {
  const { dir } = folderFor(ctx, id);
  refuseIfInUse(ctx, id);
  rmSync(dir, { recursive: true, force: true });
  ctx.jobs.forget(id);
}

// ── Recordings on disk ────────────────────────────────────────────────────

function summaryFor(entry: RecordingEntry): RecordingSummary {
  const { id, recording: saved, metadata: meta, workflow } = entry;
  if (!saved) {
    // Without a readable Recording there is nothing to replay: show the folder, with what is wrong with it.
    return {
      id,
      broken: true,
      hasWorkflow: false,
      hasFlow: false,
      problems: entry.problems,
    };
  }
  const s: RecordingSummary = {
    id,
    url: meta?.url ?? saved.startUrl,
    createdAt: meta?.createdAt ?? saved.createdAt,
    schema: saved.annotations.schema,
    status: saved.status,
    fields: saved.annotations.fields.map((f) => f.field),
    nextPage: !!saved.annotations.nextPage,
    hasWorkflow: !!workflow,
    hasFlow: !!workflow,
  };
  if (meta) s.country = meta.country;
  if (meta) s.source = meta.source;
  if (saved.annotations.list) s.listCount = saved.annotations.list.count;
  if (entry.request) s.request = entry.request;
  if (entry.unattendedTest) s.check = entry.unattendedTest;
  if (entry.replay) s.replay = entry.replay;
  if (entry.problems.length) s.problems = entry.problems;
  return s;
}

function listSummaries(recordingsDir: string): RecordingSummary[] {
  return listRecordings(recordingsDir).map(summaryFor);
}

// ── HTTP ──────────────────────────────────────────────────────────────────

function send(res: ServerResponse, reply: Reply) {
  res.writeHead(reply.status, {
    "content-type": reply.type ?? "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  const { body } = reply;
  res.end(typeof body === "string" ? body : JSON.stringify(body));
}

async function readBody(
  req: IncomingMessage,
): Promise<Record<string, unknown>> {
  if (!(req.headers["content-type"] ?? "").startsWith("application/json"))
    throw new HttpError(415, "Send JSON.");
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 10_000) throw new HttpError(413, "Too large.");
  }
  try {
    const v: unknown = raw ? JSON.parse(raw) : {};
    return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  } catch {
    throw new HttpError(400, "Invalid JSON.");
  }
}

function handleGet(ctx: ServerContext, path: string): Reply | undefined {
  if (path === "/" || path === "/index.html") {
    return {
      status: 200,
      body: readFileSync(new URL("index.html", PUBLIC), "utf8"),
      type: "text/html; charset=utf-8",
    };
  }
  if (path === "/api/state")
    return {
      status: 200,
      body: {
        job: ctx.jobs.state(),
        recordings: listSummaries(ctx.recordingsDir),
        practiceUrl: new URL("/markets", ctx.practice.url).toString(),
      },
    };
  const items = ITEMS_ROUTE.exec(path);
  if (items) return { status: 200, body: folderFor(ctx, idFrom(items[1]!)).items() };
  return undefined;
}

function handleRecordingPost(
  ctx: ServerContext,
  path: string,
  body: Record<string, unknown>,
): Reply | undefined {
  const replay = REPLAY_ROUTE.exec(path);
  if (replay) {
    startReplayJob(ctx, idFrom(replay[1]!), body.watch === true);
    return { status: 202, body: ctx.jobs.state() };
  }
  const identity = IDENTITY_ROUTE.exec(path);
  if (identity)
    return { status: 200, body: setIdentity(ctx, idFrom(identity[1]!), body) };
  const del = DELETE_ROUTE.exec(path);
  if (del) {
    deleteRecording(ctx, idFrom(del[1]!));
    return { status: 200, body: { deleted: true } };
  }
  return undefined;
}

async function handlePost(
  ctx: ServerContext,
  path: string,
  body: Record<string, unknown>,
): Promise<Reply | undefined> {
  if (path === "/api/record") {
    startRecordJob(ctx, body);
    return { status: 202, body: ctx.jobs.state() };
  }
  if (path === "/api/tutorial") {
    startTutorialJob(ctx);
    return { status: 202, body: ctx.jobs.state() };
  }
  if (path === "/api/stop") return { status: 202, body: await ctx.jobs.stop() };
  if (path === "/api/focus") {
    await ctx.jobs.focus();
    return { status: 200, body: ctx.jobs.state() };
  }
  return handleRecordingPost(ctx, path, body);
}

async function handle(
  ctx: ServerContext,
  req: IncomingMessage,
  res: ServerResponse,
) {
  const path = new URL(req.url ?? "/", "http://local").pathname;
  const method = req.method ?? "GET";
  let reply: Reply | undefined;
  if (method === "GET") reply = handleGet(ctx, path);
  if (method === "POST") reply = await handlePost(ctx, path, await readBody(req));
  if (!reply) throw new HttpError(404, "Not found.");
  send(res, reply);
}

function errorStatus(e: unknown): number {
  if (e instanceof HttpError) return e.status;
  if (e instanceof JobRefused) return 409;
  return 500;
}

export async function startWebServer(
  opts: WebServerOptions = {},
): Promise<WebServer> {
  const recordingsDir = resolve(opts.recordingsDir ?? "recordings");
  mkdirSync(recordingsDir, { recursive: true });
  const practice: FixtureSite = await startFixtureSite();
  const jobs = createJobRunner();
  const ctx: ServerContext = {
    recordingsDir,
    headless: opts.headless ?? false,
    opts,
    practice,
    jobs,
  };

  const server = createServer((req, res) => {
    handle(ctx, req, res).catch((e: unknown) => {
      send(res, { status: errorStatus(e), body: { error: (e as Error).message } });
    });
  });
  await new Promise<void>((ok, fail) => {
    server.once("error", fail);
    server.listen(opts.port ?? 4310, "127.0.0.1", () => ok());
  });
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}/`,
    practiceUrl: new URL("/markets", practice.url).toString(),
    job: () => jobs.state(),
    activePage: () => jobs.page(),
    async close() {
      await jobs.close();
      await new Promise((r) => server.close(r));
      await practice.close();
    },
  };
}
