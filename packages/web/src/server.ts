/**
 * Local demo web server (`npm start`): a home page to start a recording for a URL, or the guided tutorial, and a list
 * of saved recordings with their check result, a full replay and delete.
 *
 * Everything runs on this computer: the recording browser opens as a normal window next to the home page. One job at a
 * time. It listens on 127.0.0.1 only and accepts only JSON POSTs (a page on another site cannot send those without a
 * CORS preflight, which this server never answers). It is a demo, not a service to expose on a network.
 *
 * Each recording folder (under `recordingsDir`) holds the recorder's bundle plus:
 *   meta.json        what the form said (URL, market, source name)
 *   check.json       the quick check after "Finish recording" (a short replay compared with the marked values)
 *   flow.draft.json  the compiled draft flow
 *   records.json / replay.json   the last full replay and its summary
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { checkRecording } from "@webcrawler/cli";
import { startTutorial, type TutorialHandle } from "@webcrawler/tutorial";
import { compileDraft } from "@webcrawler/compiler";
import { parseRequestIdentity, validateFlow, type RequestIdentity } from "@webcrawler/dsl";
import { compareWithGolden, replayFlow, type RecordValues } from "@webcrawler/executor";
import { startFixtureSite, type FixtureSite } from "@webcrawler/fixture-site";
import { readBundle, startRecording, type RecordingSession } from "@webcrawler/recorder";
import type { Page } from "playwright";

export interface WebServerOptions {
  /** Default 4310. 0 picks a free port. */
  port?: number;
  /** Where recordings are saved. Default: ./recordings */
  recordingsDir?: string;
  /** Run the recording browser without a window (tests). */
  headless?: boolean;
  channel?: string;
  /** Records kept by a full replay. Default 500. */
  maxReplayRecords?: number;
  /** Tests only: keeps the recorder toolbar reachable by automated tests (see RecordOptions.openToolbarForTests). */
  openToolbarForTests?: boolean;
}

export interface Job {
  kind: "record" | "tutorial" | "replay";
  /** Recording folder (record, replay). */
  id?: string;
  title: string;
  phase: "running" | "checking" | "replaying" | "done" | "failed";
  message: string;
  startedAt: string;
}

export interface RecordingSummary {
  id: string;
  url: string;
  country?: string;
  source?: string;
  /** Field schema: custom keys or the filings preset (ADR 0002). */
  schema: "custom" | "filings";
  createdAt: string;
  status: "finished" | "aborted";
  fields: string[];
  listCount?: number;
  nextPage: boolean;
  check?: CheckSummary;
  replay?: ReplaySummary;
  hasFlow: boolean;
  /** User-Agent and extra headers every run sends. */
  request?: RequestIdentity;
}

interface CheckSummary {
  ok: boolean;
  records: number;
  pages: number;
  capped: boolean;
  error?: string;
  warnings: string[];
}

interface ReplaySummary {
  records: number;
  pages: number;
  /** Why it stopped, in plain words. */
  ended?: string;
  /** Plain-word warnings, such as no items extracted. */
  warnings?: string[];
  durationMs: number;
  goldenOk: boolean;
  at: string;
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
const ID = /^[a-z0-9][a-z0-9-]*$/i;
/** Market used when the form leaves it empty. */
export const DEFAULT_MARKET = "ZZ";

const readJson = <T>(file: string): T | undefined => {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return undefined;
  }
};
const writeJson = (file: string, value: unknown) => writeFileSync(file, JSON.stringify(value, null, 2) + "\n");
const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40) || "recording";
const stamp = () => new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function startWebServer(opts: WebServerOptions = {}): Promise<WebServer> {
  const recordingsDir = resolve(opts.recordingsDir ?? "recordings");
  mkdirSync(recordingsDir, { recursive: true });
  const headless = opts.headless ?? false;
  const practice: FixtureSite = await startFixtureSite();

  let job: Job | null = null;
  let recording: RecordingSession | undefined;
  let tutorial: TutorialHandle | undefined;
  let replayAbort: AbortController | undefined;

  const busy = () => !!job && (job.phase === "running" || job.phase === "checking" || job.phase === "replaying");
  const update = (patch: Partial<Job>) => {
    if (job) job = { ...job, ...patch };
  };
  const begin = (j: Omit<Job, "startedAt">) => {
    if (busy()) throw new HttpError(409, "Something is already running. Finish or stop it first.");
    job = { ...j, startedAt: new Date().toISOString() };
  };
  /** Runs a job in the background; a thrown error ends it as failed. */
  const run = (work: () => Promise<void>) => {
    work().catch((e: unknown) => update({ phase: "failed", message: (e as Error).message }));
  };
  const folder = (id: string) => {
    const dir = join(recordingsDir, id);
    if (!ID.test(id) || !existsSync(join(dir, "bundle.json"))) throw new HttpError(404, "No such recording.");
    return dir;
  };

  // ── Jobs ──────────────────────────────────────────────────────────────────

  function startRecordJob(body: Record<string, unknown>) {
    const url = String(body.url ?? "").trim();
    let host: string;
    try {
      const u = new URL(url);
      if (!/^https?:$/.test(u.protocol)) throw new Error();
      host = u.hostname.replace(/^www\./, "");
    } catch {
      throw new HttpError(400, "Enter a full web address, starting with http:// or https://.");
    }
    // Optional: market defaults to ZZ (ISO "user-assigned", never a real country), source to the site's host.
    const country =
      String(body.country ?? "")
        .trim()
        .toUpperCase() || DEFAULT_MARKET;
    const source = String(body.source ?? "").trim() || host.slice(0, 60);
    const schema = body.schema === "filings" ? "filings" : "custom";
    if (!/^[A-Z]{2}$/.test(country)) throw new HttpError(400, "Market must be a two-letter country code, like GB, or left empty.");
    if (source.length > 60) throw new HttpError(400, "Keep the source name under 60 characters.");
    const request = identityFrom(body);

    const id = `${country.toLowerCase()}-${slug(source)}-${stamp()}`;
    const dir = join(recordingsDir, id);
    begin({
      kind: "record",
      id,
      title: `Recording ${source} (${country})`,
      phase: "running",
      message: "Opening the browser…",
    });
    mkdirSync(dir, { recursive: true });
    writeJson(join(dir, "meta.json"), { url, country, source, schema, createdAt: new Date().toISOString() });

    run(async () => {
      const start: Parameters<typeof startRecording>[0] = { url, outDir: dir, headless, schema };
      if (opts.channel) start.channel = opts.channel;
      if (request) start.request = request;
      if (opts.openToolbarForTests) start.openToolbarForTests = true;
      recording = await startRecording(start);
      update({
        message:
          schema === "filings"
            ? "A browser window opened. Click through to the list, then use the toolbar: mark two list items, each field and the next page, then press “Finish recording”."
            : "A browser window opened. Click through to the page you want. For a list, “Mark list items” first; then “Mark field” on each value and give it a key. Press “Finish recording” when done.",
      });
      const { bundle } = await recording.finished.finally(() => (recording = undefined));
      if (bundle.status !== "finished") {
        update({ phase: "failed", message: "Stopped before “Finish recording”. What was recorded so far is kept: delete it below if you do not need it." });
        return;
      }
      update({ phase: "checking", message: "Checking: the crawler is replaying your recording on its own…" });
      const check = await checkRecording(bundle, {
        ...(opts.channel ? { channel: opts.channel } : {}),
        onProgress: ({ page, records }) => update({ message: `Checking: page ${page} · ${records} records found…` }),
      });
      const summary: CheckSummary = { ok: check.ok, records: check.records.length, pages: check.pages, capped: check.capped, warnings: check.warnings };
      if (check.error) summary.error = check.error;
      writeJson(join(dir, "check.json"), summary);
      writeJson(join(dir, "records.json"), check.records);
      const draft = compileDraft(bundle, { country, sourceName: source });
      writeJson(join(dir, "flow.draft.json"), draft.flow);
      update(
        check.ok
          ? { phase: "done", message: `Recorded. The check found ${check.records.length}${check.capped ? "+" : ""} records on ${check.pages} page(s) and they match what you marked.` }
          : { phase: "failed", message: `Saved, but the check failed: ${check.error ?? "unknown reason"} Try recording again, or do the tutorial first.` },
      );
    });
  }

  function startTutorialJob() {
    begin({ kind: "tutorial", title: "Recorder tutorial", phase: "running", message: "Opening the tutorial…" });
    run(async () => {
      const t: Parameters<typeof startTutorial>[0] = { siteUrl: practice.url, outDir: mkdtempSync(join(tmpdir(), "webcrawler-tutorial-")), headless, check: checkRecording };
      if (opts.channel) t.channel = opts.channel;
      if (opts.openToolbarForTests) t.openToolbarForTests = true;
      tutorial = await startTutorial(t);
      update({ message: "The tutorial is open in a browser window: follow the yellow panel. Close that window to stop." });
      const summary = await tutorial.done.finally(() => (tutorial = undefined));
      const all = summary.completed.length === summary.total;
      update({ phase: all ? "done" : "failed", message: `Tutorial ${all ? "complete" : "stopped"}: ${summary.completed.length} of ${summary.total} lessons done.` });
    });
  }

  /** Replays a recording's flow: hidden and fast, or (watch) in a visible window, slowed down with highlights. */
  function startReplayJob(id: string, watch: boolean) {
    const dir = folder(id);
    const parsed = validateFlow(readJson(join(dir, "flow.draft.json")));
    if (!parsed.ok) throw new HttpError(400, "This recording has no valid flow to replay.");
    const flow = parsed.flow;
    begin({
      kind: "replay",
      id,
      title: `${watch ? "Watching" : "Replaying"} ${flow.title}`,
      phase: "replaying",
      message: watch ? "Opening a browser window: watch the crawler click through and read each entry…" : "Starting a hidden browser…",
    });
    const abort = (replayAbort = new AbortController());
    run(async () => {
      let pages = 1;
      let found = 0;
      let endedWhy = "";
      const ro: Parameters<typeof replayFlow>[1] = {
        // Watch: a visible window (unless the server itself runs headless, as in tests).
        headless: !watch || headless,
        watch,
        signal: abort.signal,
        maxRecords: opts.maxReplayRecords ?? 500,
        onEvent: (e) => {
          if (e.type === "end") endedWhy = e.reason;
          if (e.type === "page") pages = Math.max(pages, e.page);
          else if (e.type === "record") found += 1;
          else return;
          update({ message: `${watch ? "Watching" : "Replaying"}: page ${pages} · ${found} records…` });
        },
      };
      if (opts.channel) ro.channel = opts.channel;
      const result = await replayFlow(flow, ro).finally(() => (replayAbort = undefined));
      const bundle = readBundle(dir);
      const golden = compareWithGolden(flow, result.records, bundle.golden, bundle.annotations.list?.pageUrl ?? bundle.finalUrl);
      writeJson(join(dir, "records.json"), result.records);
      const ended = {
        "last-page": `Reached the last page (${endedWhy || "no next page"}).`,
        "max-pages": "Stopped at the page limit; there may be more.",
        "max-records": `Stopped at the ${opts.maxReplayRecords ?? 500}-record limit; there may be more.`,
        complete: "Done.",
        stopped: "Stopped.",
      }[result.ended];
      const empty = result.records.length === 0;
      // With no items there is nothing to compare, so the warning stands in for the golden comparison.
      const goldenOk = empty || golden.ok;
      const summary: ReplaySummary = { records: result.records.length, pages, ended, warnings: result.warnings, durationMs: result.durationMs, goldenOk, at: new Date().toISOString() };
      writeJson(join(dir, "replay.json"), summary);
      update({
        phase: goldenOk ? "done" : "failed",
        message: `Replay found ${result.records.length} records on ${pages} page(s) in ${(result.durationMs / 1000).toFixed(1)} s${goldenOk ? "." : ", but they do not match the marked values."} ${ended}${result.warnings.map((w) => ` ⚠ ${w}`).join("")}`,
      });
    });
  }

  /** The identity typed in a form: a User-Agent and "Name: value" header lines. */
  function identityFrom(body: Record<string, unknown>): RequestIdentity | undefined {
    const parsed = parseRequestIdentity(String(body.userAgent ?? ""), String(body.headers ?? ""));
    if (!parsed.ok) throw new HttpError(400, parsed.error);
    return parsed.identity;
  }

  /** Changes what an existing recording's runs send: its draft flow (what replays and schedules use) and bundle. */
  function setIdentity(id: string, body: Record<string, unknown>) {
    const dir = folder(id);
    if (busy() && job?.id === id) throw new HttpError(409, "This recording is in use. Stop it or wait for it to finish first.");
    const request = identityFrom(body);
    const bundle = readJson<Record<string, unknown>>(join(dir, "bundle.json"))!;
    if (request) bundle.request = request;
    else delete bundle.request;
    writeJson(join(dir, "bundle.json"), bundle);
    const flow = readJson<Record<string, unknown>>(join(dir, "flow.draft.json"));
    if (flow) {
      if (request) flow.request = request;
      else delete flow.request;
      if (!validateFlow(flow).ok) throw new HttpError(400, "These headers would make the flow invalid.");
      writeJson(join(dir, "flow.draft.json"), flow);
    }
    return list().find((r) => r.id === id);
  }

  /** Deletes a recording folder from disk (not while a job is using it). */
  function deleteRecording(id: string) {
    const dir = folder(id);
    if (busy() && job?.id === id) throw new HttpError(409, "This recording is in use. Stop it or wait for it to finish first.");
    rmSync(dir, { recursive: true, force: true });
    if (job?.id === id) job = null;
  }

  async function focusJob() {
    if (recording) await recording.focus();
    else if (tutorial) await tutorial.focus();
    else throw new HttpError(409, "No recording window is open.");
  }

  async function stopJob() {
    if (recording) await recording.stop();
    else if (tutorial) await tutorial.page.close();
    else if (replayAbort) replayAbort.abort();
    else throw new HttpError(409, "Nothing to stop.");
  }

  // ── Recordings on disk ────────────────────────────────────────────────────

  function list(): RecordingSummary[] {
    const out: RecordingSummary[] = [];
    for (const id of readdirSync(recordingsDir)) {
      const dir = join(recordingsDir, id);
      if (!ID.test(id) || !existsSync(join(dir, "bundle.json"))) continue;
      let bundle;
      try {
        bundle = readBundle(dir);
      } catch {
        continue;
      }
      const meta = readJson<{ url?: string; country?: string; source?: string; createdAt?: string }>(join(dir, "meta.json")) ?? {};
      const s: RecordingSummary = {
        id,
        url: meta.url ?? bundle.startUrl,
        createdAt: meta.createdAt ?? bundle.createdAt,
        schema: bundle.annotations.schema,
        status: bundle.status,
        fields: bundle.annotations.fields.map((f) => f.field),
        nextPage: !!bundle.annotations.nextPage,
        hasFlow: existsSync(join(dir, "flow.draft.json")),
      };
      if (meta.country) s.country = meta.country;
      if (meta.source) s.source = meta.source;
      if (bundle.annotations.list) s.listCount = bundle.annotations.list.count;
      const request = readJson<{ request?: RequestIdentity }>(join(dir, "flow.draft.json"))?.request ?? bundle.request;
      if (request) s.request = request;
      const check = readJson<CheckSummary>(join(dir, "check.json"));
      if (check) s.check = check;
      const replay = readJson<ReplaySummary>(join(dir, "replay.json"));
      if (replay) s.replay = replay;
      out.push(s);
    }
    return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  // ── HTTP ──────────────────────────────────────────────────────────────────

  const send = (res: ServerResponse, status: number, body: unknown, type = "application/json; charset=utf-8") => {
    res.writeHead(status, { "content-type": type, "cache-control": "no-store" });
    res.end(typeof body === "string" ? body : JSON.stringify(body));
  };

  async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
    if (!(req.headers["content-type"] ?? "").startsWith("application/json")) throw new HttpError(415, "Send JSON.");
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

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const path = new URL(req.url ?? "/", "http://local").pathname;
    const method = req.method ?? "GET";
    if (method === "GET" && (path === "/" || path === "/index.html")) {
      return send(res, 200, readFileSync(new URL("index.html", PUBLIC), "utf8"), "text/html; charset=utf-8");
    }
    if (method === "GET" && path === "/api/state") return send(res, 200, { job, recordings: list(), practiceUrl: new URL("/markets", practice.url).toString() });
    const records = /^\/api\/recordings\/([^/]+)\/records$/.exec(path);
    if (method === "GET" && records) {
      const dir = folder(decodeURIComponent(records[1]!));
      return send(res, 200, readJson<RecordValues[]>(join(dir, "records.json")) ?? []);
    }
    if (method === "POST") {
      const body = await readBody(req);
      if (path === "/api/record") return send(res, 202, (startRecordJob(body), job));
      if (path === "/api/tutorial") return send(res, 202, (startTutorialJob(), job));
      if (path === "/api/stop") return send(res, 202, (await stopJob(), job));
      if (path === "/api/focus") return send(res, 200, (await focusJob(), job));
      const replay = /^\/api\/recordings\/([^/]+)\/replay$/.exec(path);
      if (replay) return send(res, 202, (startReplayJob(decodeURIComponent(replay[1]!), body.watch === true), job));
      const identity = /^\/api\/recordings\/([^/]+)\/request$/.exec(path);
      if (identity) return send(res, 200, setIdentity(decodeURIComponent(identity[1]!), body));
      const del = /^\/api\/recordings\/([^/]+)\/delete$/.exec(path);
      if (del) return send(res, 200, (deleteRecording(decodeURIComponent(del[1]!)), { deleted: true }));
    }
    throw new HttpError(404, "Not found.");
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((e: unknown) => {
      const status = e instanceof HttpError ? e.status : 500;
      send(res, status, { error: (e as Error).message });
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
    job: () => job,
    activePage: () => recording?.page ?? tutorial?.page,
    async close() {
      await recording?.stop().catch(() => undefined);
      await tutorial?.page.close().catch(() => undefined);
      await new Promise((r) => server.close(r));
      await practice.close();
    },
  };
}
