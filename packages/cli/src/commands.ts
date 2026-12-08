/**
 * CLI commands (Phase 3): record → compile → replay.
 *   webcrawler record <url> [--schema custom|filings] [--user-agent UA] [--header "Name: value"]... [--out DIR] [--headless] [--selector-attribute ATTR] [--channel NAME] [--skip-check]
 *   webcrawler tutorial [--channel NAME] [--out DIR]
 *   webcrawler compile <bundle-dir> --country CC --source-name NAME [--flow-id ID] [--out FILE]
 *   webcrawler replay <flow.json> [--golden BUNDLE_DIR] [--headed] [--max-records N] [--out FILE]
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { compileDraft } from "@webcrawler/compiler";
import { formatIssues, parseRequestIdentity, validateFlow, type FlowStep } from "@webcrawler/dsl";
import { compareWithGolden, replayFlow, type ReplayEvent } from "@webcrawler/executor";
import { startRecording } from "@webcrawler/recorder";
import { createRecordingFolder, openRecordingFolder } from "@webcrawler/recordings";
import { checkRecording, describeCheck } from "./check.js";
import { tutorial } from "./tutorial/command.js";

export interface Io {
  out: (line: string) => void;
  err: (line: string) => void;
}

const defaultIo: Io = { out: (l) => console.log(l), err: (l) => console.error(l) };

const USAGE = `Usage:
  webcrawler record <url> [--schema custom|filings] [--user-agent UA] [--header "Name: value"]... [--out DIR] [--headless] [--selector-attribute ATTR] [--channel chrome|msedge|chromium] [--skip-check]
  webcrawler tutorial [--channel chrome|msedge|chromium] [--out DIR]
  webcrawler compile <bundle-dir> --country CC --source-name NAME [--flow-id ID] [--out FILE]
  webcrawler replay <flow.json> [--golden BUNDLE_DIR] [--headed] [--max-records N] [--out FILE] [--channel NAME]`;

function outline(steps: FlowStep[], depth = 0): string[] {
  return steps.flatMap((s) => [`${"  ".repeat(depth + 1)}${s.id.padEnd(30 - depth * 2)} ${s.type}`, ...("steps" in s ? outline(s.steps, depth + 1) : [])]);
}

async function record(args: string[], io: Io): Promise<number> {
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
  // Without --out, a new Recording folder under recordings/, named like the web app's: <market>-<source>-<time>.
  const outDir = values.out ? resolve(values.out) : createRecordingFolder("recordings", { url, schema: values.schema }).dir;
  const opts: Parameters<typeof startRecording>[0] = { url, outDir, headless: values.headless ?? false, schema: values.schema };
  if (values["selector-attribute"]) opts.selectorAttribute = values["selector-attribute"];
  if (values.channel) opts.channel = values.channel;
  if (identity.identity) opts.request = identity.identity;

  const session = await startRecording(opts);
  io.out(`Recording ${url}`);
  io.out("In the browser: click through to the list, then use the toolbar (bottom-right) to:");
  io.out("  1. Mark list items (click two items)   2. Mark field (each value; 'Parent ↑' widens the selection)");
  io.out("  3. Mark next page                       4. Pick the dedupe key, then Finish recording");
  const { dir, bundle } = await session.finished;
  io.out(`\nSaved ${bundle.status} recording to ${dir}`);
  io.out(`  actions: ${bundle.actions.length}   fields: ${bundle.annotations.fields.map((f) => f.field).join(", ") || "none"}`);
  io.out(`  list: ${bundle.annotations.list ? `${bundle.annotations.list.count} items` : "not marked"}   next page: ${bundle.annotations.nextPage ? "marked" : "not marked"}`);
  if (bundle.status !== "finished") return 1;
  if (values["skip-check"]) return 0;

  io.out("\nChecking the recording: compiling a draft flow and replaying it (headless)…");
  const checkOpts: Parameters<typeof checkRecording>[1] = {};
  if (values.channel) checkOpts.channel = values.channel;
  const check = await checkRecording(bundle, checkOpts);
  for (const line of describeCheck(check)) io.out(line);
  if (!check.ok) {
    io.err("The recording was saved, but it does not replay cleanly. Consider recording again (try `webcrawler tutorial`).");
    return 1;
  }
  return 0;
}

async function compile(args: string[], io: Io): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { country: { type: "string" }, "source-name": { type: "string" }, "flow-id": { type: "string" }, out: { type: "string" } },
  });
  const dir = positionals[0];
  if (!dir || !values.country || !values["source-name"]) {
    io.err(USAGE);
    return 2;
  }
  const opts: Parameters<typeof compileDraft>[1] = { country: values.country, sourceName: values["source-name"] };
  if (values["flow-id"]) opts.flowId = values["flow-id"];
  const result = compileDraft(openRecordingFolder(dir).recording(), opts);
  const out = resolve(values.out ?? join(dir, "flow.draft.json"));
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(result.flow, null, 2) + "\n");

  const strategies = (result.flow.strategies ?? []) as { id: string; steps: FlowStep[] }[];
  for (const s of strategies) io.out([`strategy "${s.id}":`, ...outline(s.steps)].join("\n"));
  for (const w of result.warnings) io.out(`warning: ${w}`);
  if (!result.valid) {
    io.err(`\nDraft flow is NOT valid:\n${formatIssues(result.issues)}`);
    io.err(`Written anyway for inspection: ${out}`);
    return 1;
  }
  io.out(`\nValid draft flow written to ${out}`);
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

async function replay(args: string[], io: Io): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      golden: { type: "string" },
      headed: { type: "boolean", default: false },
      "max-records": { type: "string" },
      out: { type: "string" },
      channel: { type: "string" },
    },
  });
  const file = positionals[0];
  if (!file) {
    io.err(USAGE);
    return 2;
  }
  const parsed = validateFlow(JSON.parse(readFileSync(file, "utf8")));
  if (!parsed.ok) {
    io.err(`Flow is not valid:\n${formatIssues(parsed.issues)}`);
    return 1;
  }
  const flow = parsed.flow;
  const opts: Parameters<typeof replayFlow>[1] = {
    headless: !values.headed,
    onEvent: (e) => {
      const line = describeEvent(e);
      if (line) io.out(line);
    },
  };
  if (values["max-records"]) opts.maxRecords = Number(values["max-records"]);
  if (values.channel) opts.channel = values.channel;

  io.out(`Replaying "${flow.title}" (${flow.flowId} v${flow.version})`);
  const result = await replayFlow(flow, opts);
  io.out(`\n${result.records.length} records in ${(result.durationMs / 1000).toFixed(1)} s`);
  for (const r of result.records.slice(0, 5)) io.out(`  ${JSON.stringify(r)}`);
  if (result.records.length > 5) io.out(`  … ${result.records.length - 5} more`);
  if (values.out) {
    writeFileSync(values.out, JSON.stringify(result.records, null, 2) + "\n");
    io.out(`Records written to ${values.out}`);
  }

  if (values.golden) {
    const bundle = openRecordingFolder(values.golden).recording();
    const report = compareWithGolden(flow, result.records, bundle.golden, bundle.annotations.list?.pageUrl ?? bundle.finalUrl);
    if (report.ok) io.out(`\nGolden check: ✓ all ${report.checked} recorded examples match`);
    else {
      io.err(`\nGolden check: ✗ ${report.missing.length} missing, ${report.mismatches.length} mismatched`);
      for (const k of report.missing) io.err(`  missing record ${k}`);
      for (const m of report.mismatches) io.err(`  ${m.key} ${m.field}: expected ${JSON.stringify(m.expected)}, got ${JSON.stringify(m.actual)}`);
      return 1;
    }
  }
  return result.records.length ? 0 : 1;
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
