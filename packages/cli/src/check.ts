/**
 * Quick check of a fresh recording: draft-compile it and replay it straight away, so the person recording sees what
 * the crawler would extract before they leave the site. Used after `record` and at the end of each tutorial lesson.
 */
import { compileDraft } from "@webcrawler/compiler";
import { formatIssues, validateFlow, type Flow } from "@webcrawler/dsl";
import { compareWithGolden, replayFlow, type GoldenReport, type RecordValues } from "@webcrawler/executor";
import { PLACEHOLDER_MARKET, type Recording } from "@webcrawler/recordings";
import type { Browser } from "playwright";

export interface CheckOptions {
  browser?: Browser;
  channel?: string;
  /** Stop after this many records. Default: two pages' worth (enough to prove pagination), at least 20. */
  maxRecords?: number;
  /** Called as the replay goes: the page it is on and the records found so far. */
  onProgress?: (p: { page: number; records: number }) => void;
}

export interface CheckResult {
  ok: boolean;
  records: RecordValues[];
  /** Highest page number the replay reached. */
  pages: number;
  /** The replay stopped at maxRecords, so there may be more. */
  capped: boolean;
  golden?: GoldenReport;
  flow?: Flow;
  /** Why the check failed, in plain words. */
  error?: string;
  warnings: string[];
}

export async function checkRecording(bundle: Recording, opts: CheckOptions = {}): Promise<CheckResult> {
  // Country and source name are needed for a valid flow but play no part in the check.
  const draft = compileDraft(bundle, { country: PLACEHOLDER_MARKET, sourceName: "check" });
  const base = { records: [], pages: 0, capped: false, warnings: draft.warnings };
  if (!draft.valid) return { ...base, ok: false, error: `The draft flow is not valid:\n${formatIssues(draft.issues)}` };
  const parsed = validateFlow(draft.flow);
  if (!parsed.ok) return { ...base, ok: false, error: `The draft flow is not valid:\n${formatIssues(parsed.issues)}` };
  const flow = parsed.flow;

  const maxRecords = opts.maxRecords ?? Math.max(20, 2 * (bundle.annotations.list?.count ?? 10));
  let pages = 1;
  let found = 0;
  const replayOpts: Parameters<typeof replayFlow>[1] = {
    headless: true,
    maxRecords,
    onEvent: (e) => {
      if (e.type === "page") pages = Math.max(pages, e.page);
      else if (e.type === "record") found += 1;
      else return;
      opts.onProgress?.({ page: pages, records: found });
    },
  };
  if (opts.browser) replayOpts.browser = opts.browser;
  if (opts.channel) replayOpts.channel = opts.channel;

  let records: RecordValues[];
  try {
    records = (await replayFlow(flow, replayOpts)).records;
  } catch (e) {
    return { ...base, flow, ok: false, error: `Replaying the recording failed: ${(e as Error).message}` };
  }
  const golden = compareWithGolden(flow, records, bundle.golden, bundle.annotations.list?.pageUrl ?? bundle.finalUrl);
  const result: CheckResult = { ok: records.length > 0 && golden.ok, records, pages, capped: records.length >= maxRecords, golden, flow, warnings: draft.warnings };
  if (!records.length) result.error = "The replay found no records.";
  else if (!golden.ok) result.error = "The records found do not match the values you marked.";
  return result;
}

/** Plain-language summary lines for a terminal. */
export function describeCheck(r: CheckResult): string[] {
  const lines: string[] = [];
  if (r.records.length) {
    lines.push(`  ${r.records.length}${r.capped ? "+" : ""} records from ${r.pages} page${r.pages === 1 ? "" : "s"}${r.capped ? " (stopped early; the full run will continue)" : ""}`);
  }
  if (r.golden) {
    if (r.golden.ok) lines.push(`  ✓ your ${r.golden.checked} marked rows match`);
    else {
      for (const k of r.golden.missing) lines.push(`  ✗ marked row ${k ?? "(no key)"} was not found`);
      for (const m of r.golden.mismatches) lines.push(`  ✗ ${m.field}: expected ${JSON.stringify(m.expected)}, got ${JSON.stringify(m.actual)}`);
    }
  }
  if (r.error) lines.push(`  ✗ ${r.error}`);
  for (const w of r.warnings) lines.push(`  warning: ${w}`);
  return lines;
}
