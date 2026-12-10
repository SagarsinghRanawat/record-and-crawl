/**
 * CLI commands: record → compile → replay.
 *   webcrawler record <url> [--schema custom|filings] [--user-agent UA] [--header "Name: value"]... [--out DIR] [--headless] [--selector-attribute ATTR] [--channel NAME] [--skip-check]
 *   webcrawler tutorial [--channel NAME] [--out DIR]
 *   webcrawler compile <recording-folder> --country CC --source-name NAME [--workflow-id ID] [--out FILE]
 *   webcrawler replay <recording-folder | workflow.json> [--golden RECORDING_FOLDER] [--headed] [--max-items N] [--out FILE]
 */
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { compileDraft } from "@webcrawler/compiler";
import { formatIssues, parseRequestIdentity, validateWorkflow, type RequestIdentity, type Workflow, type WorkflowStep } from "@webcrawler/dsl";
import type { ReplayEvent } from "@webcrawler/executor";
import { startRecording } from "@webcrawler/recorder";
import {
  createRecordingFolder,
  describeReplay,
  openRecordingFolder,
  type Recording,
  RecordingFolderError,
  replayRecording,
  replayWorkflow,
  runUnattendedTest,
  type ReplayRecordingOptions,
  type ReplaySummary,
} from "@webcrawler/recordings";
import { tutorial } from "./tutorial.js";

export interface Io {
  out: (line: string) => void;
  err: (line: string) => void;
}

const defaultIo: Io = { out: (l) => console.log(l), err: (l) => console.error(l) };

const USAGE = `Usage:
  webcrawler record <url> [--schema custom|filings] [--user-agent UA] [--header "Name: value"]... [--out DIR] [--headless] [--selector-attribute ATTR] [--channel chrome|msedge|chromium] [--skip-check]
  webcrawler tutorial [--channel chrome|msedge|chromium] [--out DIR]
  webcrawler compile <recording-folder> --country CC --source-name NAME [--workflow-id ID] [--out FILE]
  webcrawler replay <recording-folder | workflow.json> [--golden RECORDING_FOLDER] [--headed] [--max-items N] [--out FILE] [--channel NAME]`;

function outline(steps: WorkflowStep[], depth = 0): string[] {
  return steps.flatMap((s) => [`${"  ".repeat(depth + 1)}${s.id.padEnd(30 - depth * 2)} ${s.type}`, ...("steps" in s ? outline(s.steps, depth + 1) : [])]);
}

interface RecordArgs {
  url: string;
  schema: "custom" | "filings";
  out: string | undefined;
  headless: boolean;
  selectorAttribute: string | undefined;
  channel: string | undefined;
  skipCheck: boolean;
  identity: RequestIdentity | undefined;
}

/** The command line of `record`, checked; or the exit code when it is wrong. */
function parseRecordArgs(args: string[], io: Io): RecordArgs | number {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      out: { type: "string" },
      headless: { type: "boolean", default: false },
      "selector-attribute": { type: "string" },
      channel: { type: "string" },
      "skip-check": { type: "boolean", default: false },
      schema: { type: "string", default: "custom" },
      "user-agent": { type: "string" },
      header: { type: "string", multiple: true },
    },
  });
  const url = positionals[0];
  if (values.schema !== "custom" && values.schema !== "filings") {
    io.err("--schema must be custom (name your own keys) or filings (the filings fields).");
    return 2;
  }
  if (!url) {
    io.err(USAGE);
    return 2;
  }
  const identity = parseRequestIdentity(values["user-agent"] ?? "", (values.header ?? []).join("\n"));
  if (!identity.ok) {
    io.err(identity.error);
    return 2;
  }
  return {
    url,
    schema: values.schema,
    out: values.out,
    headless: values.headless ?? false,
    selectorAttribute: values["selector-attribute"],
    channel: values.channel,
    skipCheck: values["skip-check"] ?? false,
    identity: identity.identity,
  };
}

function printRecordingSaved(io: Io, dir: string, recording: Recording): void {
  io.out(`\nSaved ${recording.status} Recording to ${dir}`);
  io.out(`  actions: ${recording.actions.length}   fields: ${recording.annotations.fields.map((f) => f.field).join(", ") || "none"}`);
  io.out(`  list: ${recording.annotations.list ? `${recording.annotations.list.count} items` : "not marked"}   next page: ${recording.annotations.nextPage ? "marked" : "not marked"}`);
}

async function runRecordTest(io: Io, dir: string, channel: string | undefined): Promise<number> {
  io.out("\nUnattended test: compiling the Workflow and replaying it in a hidden browser…");
  const testOpts: ReplayRecordingOptions = {};
  if (channel) testOpts.channel = channel;
  const test = await runUnattendedTest(openRecordingFolder(dir), testOpts);
  for (const line of describeReplay(test)) io.out(`  ${line}`);
  if (!test.ok) {
    io.err("The Recording was saved, but its Workflow does not replay cleanly. Consider making a new Recording (try `webcrawler tutorial`).");
    return 1;
  }
  return 0;
}

async function record(args: string[], io: Io): Promise<number> {
  const parsed = parseRecordArgs(args, io);
  if (typeof parsed === "number") return parsed;
  const { url, schema } = parsed;
  // Without --out, a new Recording folder under recordings/, named like the web app's: <market>-<source>-<time>.
  const outDir = parsed.out ? resolve(parsed.out) : createRecordingFolder("recordings", { url, schema }).dir;
  const opts: Parameters<typeof startRecording>[0] = { url, outDir, headless: parsed.headless, schema };
  if (parsed.selectorAttribute) opts.selectorAttribute = parsed.selectorAttribute;
  if (parsed.channel) opts.channel = parsed.channel;
  if (parsed.identity) opts.request = parsed.identity;

  const session = await startRecording(opts);
  io.out(`Recording ${url}`);
  io.out("In the browser: click through to the list, then use the toolbar (bottom-right) to:");
  io.out("  1. Mark List items (click two Items)   2. Mark field (each value; 'Parent ↑' widens the selection)");
  io.out("  3. Mark next page                       4. Pick the dedupe key, then Finish recording");
  const { dir, recording } = await session.finished;
  printRecordingSaved(io, dir, recording);
  if (recording.status !== "finished") return 1;
  if (parsed.skipCheck) return 0;
  return runRecordTest(io, dir, parsed.channel);
}

async function compile(args: string[], io: Io): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { country: { type: "string" }, "source-name": { type: "string" }, "flow-id": { type: "string" }, "workflow-id": { type: "string" }, out: { type: "string" } },
  });
  const dir = positionals[0];
  if (!dir || !values.country || !values["source-name"]) {
    io.err(USAGE);
    return 2;
  }
  const opts: Parameters<typeof compileDraft>[1] = { country: values.country, sourceName: values["source-name"] };
  const workflowId = values["workflow-id"] ?? values["flow-id"];
  if (workflowId) opts.workflowId = workflowId;
  const folder = openRecordingFolder(dir);
  const result = compileDraft(folder.recording(), opts);

  const strategies = (result.workflow.strategies ?? []) as { id: string; steps: WorkflowStep[] }[];
  for (const s of strategies) io.out([`strategy "${s.id}":`, ...outline(s.steps)].join("\n"));
  for (const w of result.warnings) io.out(`warning: ${w}`);
  // Every write goes through the Recording folder, which checks the Workflow first: an invalid draft is never saved.
  let saved: Workflow;
  try {
    saved = folder.saveWorkflow(result.workflow);
  } catch (e) {
    if (!(e instanceof RecordingFolderError)) throw e;
    io.err(`\nDraft Workflow is NOT valid, so it was not saved:\n${result.valid ? e.message : formatIssues(result.issues)}`);
    return 1;
  }
  if (values.out) {
    const out = resolve(values.out);
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, JSON.stringify(saved, null, 2) + "\n");
  }
  io.out(`\nValid draft Workflow saved in ${folder.dir}${values.out ? ` and written to ${resolve(values.out)}` : ""}`);
  return 0;
}

function describeEvent(e: ReplayEvent): string | undefined {
  switch (e.type) {
    case "page":
      return `page ${e.page}`;
    case "fallback-selector":
      return `  ! ${e.id}: primary selector failed, used candidate #${e.candidate + 1} (${JSON.stringify(e.selector)})`;
    case "skipped":
      return `  - ${e.id} (${e.stepType}) skipped: ${e.reason}`;
    case "missing-field":
      return `  ! ${e.id}: field ${e.field} not found`;
    default:
      return undefined;
  }
}

interface ReplayArgs {
  target: string;
  golden: string | undefined;
  out: string | undefined;
  opts: ReplayRecordingOptions;
}

/** The command line of `replay`, checked; or the exit code when it is wrong. */
function parseReplayArgs(args: string[], io: Io): ReplayArgs | number {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      golden: { type: "string" },
      headed: { type: "boolean", default: false },
      "max-records": { type: "string" },
      "max-items": { type: "string" },
      out: { type: "string" },
      channel: { type: "string" },
    },
  });
  const target = positionals[0];
  if (!target) {
    io.err(USAGE);
    return 2;
  }
  const opts: ReplayRecordingOptions = {
    headless: !values.headed,
    onEvent: (e) => {
      const line = describeEvent(e);
      if (line) io.out(line);
    },
  };
  const maxItems = values["max-items"] ?? values["max-records"];
  if (maxItems) opts.maxItems = Number(maxItems);
  if (values.channel) opts.channel = values.channel;
  return { target, golden: values.golden, out: values.out, opts };
}

/** Replays a Recording folder or a Workflow file; or gives the exit code when the file is not a valid Workflow. */
async function runReplayTarget(io: Io, { target, golden, opts }: ReplayArgs): Promise<ReplaySummary | number> {
  if (statSync(target).isDirectory()) {
    // A Recording folder: replays its Workflow and keeps the result in the folder.
    const folder = openRecordingFolder(target);
    io.out(`Replaying the Recording in ${folder.dir}`);
    return replayRecording(folder, opts);
  }
  const parsed = validateWorkflow(JSON.parse(readFileSync(target, "utf8")));
  if (!parsed.ok) {
    io.err(`Workflow is not valid:\n${formatIssues(parsed.issues)}`);
    return 1;
  }
  const workflow = parsed.workflow;
  io.out(`Replaying "${workflow.title}" (${workflow.flowId} v${workflow.version})`);
  const comparedWith = golden ? { comparedWith: openRecordingFolder(golden).recording() } : {};
  return replayWorkflow(workflow, { ...opts, ...comparedWith });
}

function printReplaySummary(io: Io, summary: ReplaySummary, out: string | undefined): void {
  io.out("");
  for (const line of describeReplay(summary)) io.out(line);
  for (const item of summary.items.slice(0, 5)) io.out(`  ${JSON.stringify(item)}`);
  if (summary.items.length > 5) io.out(`  … ${summary.items.length - 5} more`);
  if (out) {
    writeFileSync(out, JSON.stringify(summary.items, null, 2) + "\n");
    io.out(`Items written to ${out}`);
  }
}

async function replay(args: string[], io: Io): Promise<number> {
  const parsed = parseReplayArgs(args, io);
  if (typeof parsed === "number") return parsed;
  const summary = await runReplayTarget(io, parsed);
  if (typeof summary === "number") return summary;
  printReplaySummary(io, summary, parsed.out);
  return summary.ok && summary.items.length ? 0 : 1;
}

export async function main(argv: string[], io: Io = defaultIo): Promise<number> {
  const [command, ...rest] = argv;
  try {
    switch (command) {
      case "record":
        return await record(rest, io);
      case "tutorial":
        return await tutorial(rest, io);
      case "compile":
        return await compile(rest, io);
      case "replay":
        return await replay(rest, io);
      default:
        io.err(USAGE);
        return command ? 2 : 0;
    }
  } catch (e) {
    io.err(`error: ${(e as Error).message}`);
    return 1;
  }
}
