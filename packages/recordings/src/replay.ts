/**
 * Replay a Recording: the one place that compiles a Recording folder's Workflow, runs it, counts pages, compares the
 * Items with the values the person marked and says what happened in plain words. The CLI, the web app and the tutorial
 * all call it, so they describe a Replay the same way.
 *
 * - The Unattended test, straight after a Recording: compiles the Workflow with the Recording's real market and source,
 *   keeps it, and replays the first two pages' worth of Items in a visible browser window (tests ask for a hidden one).
 * - A full Replay: runs the folder's Workflow (compiling it only if there is none yet) to the end of the List.
 */
import { compileDraft } from "@webcrawler/compiler";
import { formatIssues, validateWorkflow, type Workflow } from "@webcrawler/dsl";
import { compareWithGolden, replayWorkflow as replayInExecutor, type EndReason, type GoldenReport, type ReplayEvent, type ReplayOptions } from "@webcrawler/executor";
import { PLACEHOLDER_MARKET, type Item, type RecordingFolder } from "./folder.js";
import type { Recording } from "./recording.js";

export interface ReplayRecordingOptions {
  /** Reuse a running browser. */
  browser?: ReplayOptions["browser"];
  channel?: string;
  /** Stop after this many Items. Unattended test default: two pages' worth, at least 20. Replay default: no limit. */
  maxItems?: number;
  /** Called as it goes: the page it is on and the Items found so far. */
  onProgress?: (p: { page: number; items: number }) => void;
  /** Called with each thing the executor reports, such as a step skipped or a fallback selector used. */
  onEvent?: (e: ReplayEvent) => void;
  /** Replay only: a visible, slowed-down window a person can follow (the Watch replay). */
  watch?: boolean;
  /** False shows the browser window. Default: hidden for a Replay, visible for the Unattended test (a hidden one is for tests). */
  headless?: boolean;
  /** Stops it; the Items found so far are kept. */
  signal?: AbortSignal;
}

/** What an Unattended test or a Replay did, in plain words. `describeReplay` turns it into lines for a person. */
export interface ReplaySummary {
  /** It ran, found Items (Unattended test) and they match the marked values. */
  ok: boolean;
  items: Item[];
  /** Highest page number it reached. */
  pages: number;
  durationMs: number;
  /** Why it ended, as the executor says it; undefined when it failed before ending. */
  endReason?: EndReason;
  /** Why it ended, in plain words. */
  endedText: string;
  /** It stopped at a limit, so there may be more. */
  capped: boolean;
  /** The comparison with the values marked while recording; undefined when there was nothing to compare. */
  comparison?: GoldenReport;
  /** Why it failed, in plain words. */
  error?: string;
  /** Unattended test only: true when it ran in a visible window, false when hidden. `describeReplay` adds a note about it. */
  visibleWindow?: boolean;
  /** Things to look at that did not stop it: from compiling, and from the Replay (such as no Items extracted). */
  warnings: string[];
  /** The Workflow it ran. */
  workflow?: Workflow;
}

/**
 * The Unattended test: compiles the folder's Recording with its real market and source, keeps the Workflow, replays it
 * in a visible window (`headless: true` hides it, as tests do) and keeps the result and its Items in the folder. The
 * window is closed afterwards; `signal` stops it.
 */
export async function runUnattendedTest(folder: RecordingFolder, opts: ReplayRecordingOptions = {}): Promise<ReplaySummary> {
  const recording = folder.recording();
  const compiled = compile(folder, recording);
  let summary: ReplaySummary;
  if (!compiled.ok) summary = failed(compiled.error, compiled.warnings);
  else {
    folder.saveWorkflow(compiled.workflow);
    const maxItems = opts.maxItems ?? Math.max(20, 2 * (recording.annotations.list?.count ?? 10));
    summary = await replayAndCompare(compiled.workflow, recording, { ...opts, maxItems, headless: opts.headless ?? false, watch: false });
    summary.visibleWindow = !(opts.headless ?? false);
    summary.warnings = [...compiled.warnings, ...summary.warnings];
    if (!summary.error && !summary.items.length) summary.error = "The Unattended test found no Items.";
    summary.ok = !summary.error;
  }
  const saved = { ok: summary.ok, records: summary.items.length, pages: summary.pages, capped: summary.capped, warnings: summary.warnings };
  folder.saveUnattendedTest(summary.error ? { ...saved, error: summary.error } : saved);
  folder.saveItems(summary.items);
  return summary;
}

/**
 * A full Replay of the folder's Workflow; a folder without one has it compiled and kept first. Keeps the result and
 * its Items in the folder. A Replay that finds no Items still finishes, with the "No items extracted" warning.
 */
export async function replayRecording(folder: RecordingFolder, opts: ReplayRecordingOptions = {}): Promise<ReplaySummary> {
  const recording = folder.recording();
  let workflow = folder.workflow();
  let warnings: string[] = [];
  if (!workflow) {
    const compiled = compile(folder, recording);
    if (!compiled.ok) return failed(compiled.error, compiled.warnings);
    workflow = folder.saveWorkflow(compiled.workflow);
    warnings = compiled.warnings;
  }
  const summary = await replayAndCompare(workflow, recording, opts);
  summary.warnings = [...warnings, ...summary.warnings];
  if (!summary.endReason) return summary;
  folder.saveItems(summary.items);
  folder.saveReplay({
    records: summary.items.length,
    pages: summary.pages,
    ended: summary.endedText,
    warnings: summary.warnings,
    durationMs: summary.durationMs,
    goldenOk: summary.comparison?.ok ?? true,
    at: new Date().toISOString(),
  });
  return summary;
}

/**
 * A Replay of a Workflow kept outside a Recording folder, such as a file passed to the CLI. With `comparedWith`, its
 * Items are compared with that Recording's marked values. Nothing is saved.
 */
export function replayWorkflow(workflow: Workflow, opts: ReplayRecordingOptions & { comparedWith?: Recording } = {}): Promise<ReplaySummary> {
  return replayAndCompare(workflow, opts.comparedWith, opts);
}

/** After an Unattended test: a hidden Replay is not guaranteed to work, whatever the test did. */
const HIDDEN_REPLAY_NOTE =
  "A hidden Replay (Replay all, scheduled Replays) may still be refused by sites that block hidden browsers: try Replay all once, and use Watch replay if it fails.";

/** Plain-English lines describing an Unattended test or a Replay, the same wording everywhere. */
export function describeReplay(s: ReplaySummary): string[] {
  const lines: string[] = [];
  if (s.endReason) {
    const n = `${s.items.length}${s.capped ? "+" : ""}`;
    lines.push(`${n} Item${n === "1" ? "" : "s"} from ${s.pages} page${s.pages === 1 ? "" : "s"} in ${(s.durationMs / 1000).toFixed(1)} s`);
    lines.push(`Ended: ${s.endedText}`);
  }
  if (s.comparison) {
    if (s.comparison.ok) lines.push(`✓ your ${s.comparison.checked} marked Items match`);
    for (const k of s.comparison.missing) lines.push(`✗ marked Item ${k ?? "(no key)"} was not found`);
    for (const m of s.comparison.mismatches) lines.push(`✗ ${m.field}: expected ${JSON.stringify(m.expected)}, got ${JSON.stringify(m.actual)}`);
  }
  if (s.error) lines.push(`✗ ${s.error}`);
  for (const w of s.warnings) lines.push(`warning: ${w}`);
  if (s.visibleWindow !== undefined) lines.push(`${s.visibleWindow ? "Ran in a visible browser window." : "Ran in a hidden browser."} ${HIDDEN_REPLAY_NOTE}`);
  return lines;
}

// ── Inside ──────────────────────────────────────────────────────────────────

type Compiled = { ok: true; workflow: Workflow; warnings: string[] } | { ok: false; error: string; warnings: string[] };

/** Compiles the Recording with the market and source the person gave; folders without them get the placeholders. */
function compile(folder: RecordingFolder, recording: Recording): Compiled {
  const metadata = folder.metadata();
  const country = metadata?.country ?? PLACEHOLDER_MARKET;
  const sourceName = metadata?.source ?? new URL(recording.startUrl).hostname.replace(/^www\./, "");
  const draft = compileDraft(recording, { country, sourceName });
  if (!draft.valid) return { ok: false, error: `The Workflow is not valid:\n${formatIssues(draft.issues)}`, warnings: draft.warnings };
  const parsed = validateWorkflow(draft.workflow);
  if (!parsed.ok) return { ok: false, error: `The Workflow is not valid:\n${formatIssues(parsed.issues)}`, warnings: draft.warnings };
  return { ok: true, workflow: parsed.workflow, warnings: draft.warnings };
}

function failed(error: string, warnings: string[] = []): ReplaySummary {
  return { ok: false, items: [], pages: 0, durationMs: 0, endedText: "It did not run.", capped: false, error, warnings };
}

/** Runs the Workflow and compares its Items with the marked values. */
async function replayAndCompare(workflow: Workflow, recording: Recording | undefined, opts: ReplayRecordingOptions): Promise<ReplaySummary> {
  let pages = 1;
  let found = 0;
  let lastPageWhy = "";
  const replayOpts: ReplayOptions = {
    headless: opts.headless ?? true,
    onEvent: (e) => {
      opts.onEvent?.(e);
      if (e.type === "end") lastPageWhy = e.reason;
      if (e.type === "page") pages = Math.max(pages, e.page);
      else if (e.type === "item") found += 1;
      else return;
      opts.onProgress?.({ page: pages, items: found });
    },
  };
  if (opts.maxItems !== undefined) replayOpts.maxItems = opts.maxItems;
  if (opts.browser) replayOpts.browser = opts.browser;
  if (opts.channel) replayOpts.channel = opts.channel;
  if (opts.watch) replayOpts.watch = true;
  if (opts.signal) replayOpts.signal = opts.signal;

  let result: Awaited<ReturnType<typeof replayInExecutor>>;
  try {
    result = await replayInExecutor(workflow, replayOpts);
  } catch (e) {
    return { ...failed(`Replaying the Recording failed: ${(e as Error).message}`), workflow };
  }
  const endedText = {
    "last-page": `Reached the last page (${lastPageWhy || "no next page"}).`,
    "max-pages": "Stopped at the page limit; there may be more.",
    "max-items": `Stopped at the ${opts.maxItems}-Item limit; there may be more.`,
    complete: "Done.",
    stopped: "Stopped.",
  }[result.ended];
  const summary: ReplaySummary = {
    ok: true,
    items: result.items,
    pages,
    durationMs: result.durationMs,
    endReason: result.ended,
    endedText,
    capped: result.ended === "max-items" || result.ended === "max-pages",
    warnings: result.warnings,
    workflow,
  };
  // With no Items there is nothing to compare: the "No items extracted" warning stands in for the comparison.
  if (recording && result.items.length) {
    summary.comparison = compareWithGolden(workflow, result.items, recording.golden, recording.annotations.list?.pageUrl ?? recording.finalUrl);
    if (!summary.comparison.ok) {
      summary.ok = false;
      summary.error = "The Items found do not match the values you marked.";
    }
  }
  return summary;
}
