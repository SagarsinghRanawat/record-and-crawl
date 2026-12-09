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
  runUnattendedTest,
  type UnattendedTestResult,
} from "@webcrawler/recordings";
import type { Page } from "playwright";
import { createJobRunner, type Job, JobRefused } from "./jobs.js";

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

export async function startWebServer(
  opts: WebServerOptions = {},
): Promise<WebServer> {
  const recordingsDir = resolve(opts.recordingsDir ?? "recordings");
  mkdirSync(recordingsDir, { recursive: true });
  const headless = opts.headless ?? false;
  const practice: FixtureSite = await startFixtureSite();

  const jobs = createJobRunner();
  const folder = (id: string): RecordingFolder => {
    const found = findRecording(recordingsDir, id);
    if (!found) throw new HttpError(404, "No such recording.");
    return found;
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
    const request = identityFrom(body);

    jobs.start(
      {
        kind: "record",
        title: country
          ? `Recording ${source} (${country})`
          : `Recording ${source}`,
        phase: "running",
        message: "Opening the browser…",
      },
      async ({ update, attach }) => {
        // Before the first await, so the folder exists (and the job names it) by the time start returns.
        const folder = createRecordingFolder(recordingsDir, {
          url,
          market: country,
          source,
          schema,
        });
        update({ id: folder.id });
        const start: Parameters<typeof startRecording>[0] = {
          url,
          outDir: folder.dir,
          headless,
          schema,
        };
        if (opts.channel) start.channel = opts.channel;
        if (request) start.request = request;
        if (opts.openToolbarForTests) start.openToolbarForTests = true;
        const recording = await startRecording(start);
        update({
          message:
            schema === "filings"
              ? "A browser window opened. Click through to the list, then use the toolbar: mark two list items, each field and the next page, then press “Finish recording”."
              : "A browser window opened. Click through to the page you want. For a list, “Mark list items” first; then “Mark field” on each value and give it a key. Press “Finish recording” when done.",
        });
        const { recording: made } = await attach(recording, recording.finished);
        if (made.status !== "finished") {
          update({
            phase: "failed",
            message:
              "Stopped before “Finish recording”. What was recorded so far is kept: delete it below if you do not need it.",
          });
          return;
        }
        update({
          phase: "checking",
          message:
            "Unattended test: the crawler is replaying your Recording on its own, in a browser window…",
        });
        // Compiles the Workflow once, with this market and source, and keeps it with the result.
        // A visible window, so sites that refuse hidden browsers can still be tested (tests run the server headless).
        // Stop ends it and closes its window.
        const stopTest = new AbortController();
        const check = await attach(
          { stop: () => stopTest.abort() },
          runUnattendedTest(folder, {
            headless,
            signal: stopTest.signal,
            ...(opts.channel ? { channel: opts.channel } : {}),
            onProgress: ({ page, items }) =>
              update({
                message: `Unattended test: page ${page} · ${items} Items found…`,
              }),
          }),
        );
        update(
          check.ok
            ? {
                phase: "done",
                message: [
                  "Recorded. The Unattended test replayed it on its own:",
                  ...describeReplay(check),
                ].join("\n"),
              }
            : {
                phase: "failed",
                message: [
                  "Saved, but the Unattended test failed:",
                  ...describeReplay(check),
                  "Try recording again, or do the tutorial first.",
                ].join("\n"),
              },
        );
      },
    );
  }

  function startTutorialJob() {
    jobs.start(
      {
        kind: "tutorial",
        title: "Recorder tutorial",
        phase: "running",
        message: "Opening the tutorial…",
      },
      async ({ update, attach }) => {
        const t: Parameters<typeof startTutorial>[0] = {
          siteUrl: practice.url,
          outDir: mkdtempSync(join(tmpdir(), "webcrawler-tutorial-")),
          headless,
        };
        if (opts.channel) t.channel = opts.channel;
        if (opts.openToolbarForTests) t.openToolbarForTests = true;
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

  /** Replays a Recording folder's Workflow: hidden and fast, or (watch) in a visible window, slowed down with highlights. */
  function startReplayJob(id: string, watch: boolean) {
    const recordingFolder = folder(id);
    let workflow: Workflow | undefined;
    try {
      workflow = recordingFolder.workflow();
    } catch {
      /* corrupt: reported in the list */
    }
    if (!workflow)
      throw new HttpError(
        400,
        "This Recording has no valid Workflow to replay.",
      );
    const title = `${watch ? "Watching" : "Replaying"} ${workflow.title}`;
    const message = watch
      ? "Opening a browser window: watch the crawler click through and read each entry…"
      : "Starting a hidden browser…";
    jobs.start(
      { kind: "replay", id, title, phase: "replaying", message },
      async ({ update, attach }) => {
        const abort = new AbortController();
        const ro: ReplayRecordingOptions = {
          // Watch: a visible window (unless the server itself runs headless, as in tests).
          headless: !watch || headless,
          watch,
          signal: abort.signal,
          maxItems: opts.maxReplayItems ?? 500,
          onProgress: ({ page, items }) =>
            update({
              message: `${watch ? "Watching" : "Replaying"}: page ${page} · ${items} Items…`,
            }),
        };
        if (opts.channel) ro.channel = opts.channel;
        // Keeps the Items and the result in the Recording folder.
        const summary = await attach(
          { stop: () => abort.abort() },
          replayRecording(recordingFolder, ro),
        );
        update({
          phase: summary.ok ? "done" : "failed",
          message: describeReplay(summary).join("\n"),
        });
      },
    );
  }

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

  /** Changes what an existing Recording's Replays send: its Request identity, in its Workflow and its Recording. */
  function setIdentity(id: string, body: Record<string, unknown>) {
    const recordingFolder = folder(id);
    if (jobs.inUse(id))
      throw new HttpError(
        409,
        "This recording is in use. Stop it or wait for it to finish first.",
      );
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
    return list().find((r) => r.id === id);
  }

  /** Deletes a recording folder from disk (not while a job is using it). */
  function deleteRecording(id: string) {
    const { dir } = folder(id);
    if (jobs.inUse(id))
      throw new HttpError(
        409,
        "This recording is in use. Stop it or wait for it to finish first.",
      );
    rmSync(dir, { recursive: true, force: true });
    jobs.forget(id);
  }

  // ── Recordings on disk ────────────────────────────────────────────────────

  function list(): RecordingSummary[] {
    const out: RecordingSummary[] = [];
    for (const entry of listRecordings(recordingsDir)) {
      const { id, recording: saved, metadata: meta, workflow } = entry;
      if (!saved) {
        // Without a readable Recording there is nothing to replay: show the folder, with what is wrong with it.
        out.push({
          id,
          broken: true,
          hasWorkflow: false,
          hasFlow: false,
          problems: entry.problems,
        });
        continue;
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
      out.push(s);
    }
    return out;
  }

  // ── HTTP ──────────────────────────────────────────────────────────────────

  const send = (
    res: ServerResponse,
    status: number,
    body: unknown,
    type = "application/json; charset=utf-8",
  ) => {
    res.writeHead(status, {
      "content-type": type,
      "cache-control": "no-store",
    });
    res.end(typeof body === "string" ? body : JSON.stringify(body));
  };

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

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const path = new URL(req.url ?? "/", "http://local").pathname;
    const method = req.method ?? "GET";
    if (method === "GET" && (path === "/" || path === "/index.html")) {
      return send(
        res,
        200,
        readFileSync(new URL("index.html", PUBLIC), "utf8"),
        "text/html; charset=utf-8",
      );
    }
    if (method === "GET" && path === "/api/state")
      return send(res, 200, {
        job: jobs.state(),
        recordings: list(),
        practiceUrl: new URL("/markets", practice.url).toString(),
      });
    const items = /^\/api\/recordings\/([^/]+)\/(?:items|records)$/.exec(path);
    if (method === "GET" && items) {
      return send(res, 200, folder(idFrom(items[1]!)).items());
    }
    if (method === "POST") {
      const body = await readBody(req);
      if (path === "/api/record")
        return send(res, 202, (startRecordJob(body), jobs.state()));
      if (path === "/api/tutorial")
        return send(res, 202, (startTutorialJob(), jobs.state()));
      if (path === "/api/stop") return send(res, 202, await jobs.stop());
      if (path === "/api/focus")
        return send(res, 200, (await jobs.focus(), jobs.state()));
      const replay = /^\/api\/recordings\/([^/]+)\/replay$/.exec(path);
      if (replay)
        return send(
          res,
          202,
          (startReplayJob(idFrom(replay[1]!), body.watch === true),
          jobs.state()),
        );
      const identity = /^\/api\/recordings\/([^/]+)\/request$/.exec(path);
      if (identity)
        return send(res, 200, setIdentity(idFrom(identity[1]!), body));
      const del = /^\/api\/recordings\/([^/]+)\/delete$/.exec(path);
      if (del)
        return send(
          res,
          200,
          (deleteRecording(idFrom(del[1]!)), { deleted: true }),
        );
    }
    throw new HttpError(404, "Not found.");
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((e: unknown) => {
      const status =
        e instanceof HttpError ? e.status : e instanceof JobRefused ? 409 : 500;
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
    job: () => jobs.state(),
    activePage: () => jobs.page(),
    async close() {
      await jobs.close();
      await new Promise((r) => server.close(r));
      await practice.close();
    },
  };
}
