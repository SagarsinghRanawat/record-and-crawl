/**
 * Replay a Recording: the one place that compiles a Recording folder's Workflow, runs it, counts pages, compares the
 * Items with the values the person marked and says what happened in plain words. The CLI, the web app, the MCP server and the tutorial
 * all call it, so they describe a Replay the same way.
 *
 * - The Unattended test, straight after a Recording: compiles the Workflow with the Recording's real market and source,
 *   keeps it, and replays the first two pages' worth of Items hidden, the way a scheduled Replay runs.
 * - A full Replay: runs the folder's Workflow (compiling it only if there is none yet) to the end of the List.
 *
 * Either one loads the website again in a fresh session. Selectors it shows to be out of date (a generated id or class)
 * leave the Workflow, in the same way for a Recording made by a person and one made by an agent.
 */
import { compileDraft } from "@webcrawler/compiler";
import { formatIssues, validateWorkflow, type Workflow, type WorkflowStep } from "@webcrawler/dsl";
import { compareWithGolden, SiteRefusedError, StepError, replayWorkflow as replayInExecutor, type EndReason, type GoldenReport, type ReplayEvent, type ReplayOptions, type ReplayResult, type Selector } from "@webcrawler/executor";
import { hashWorkflow, PLACEHOLDER_MARKET, type Item, type ProposalRecord, type RecordingFolder } from "./folder.js";
import type { Recording } from "./recording.js";

export interface ReplayRecordingOptions {
  channel?: string;
  /** Stop after this many Items. Unattended test default: two pages' worth, at least 20. Replay default: no limit. */
  maxItems?: number;
  /** Called as it goes: the page it is on and the Items found so far. */
  onProgress?: (p: { page: number; items: number }) => void;
  /** Called with each thing the executor reports, such as a step skipped or a fallback selector used. */
  onEvent?: (e: ReplayEvent) => void;
  /**
   * Unattended test only: tests the folder's Workflow as it is, instead of compiling the Recording again first. An
   * approval belongs to one exact version, so this is the way to test an approved Workflow.
   */
  savedWorkflow?: boolean;
  /** Replay only: a visible, slowed-down window a person can follow (the Watch replay). */
  watch?: boolean;
  /** False shows the browser window. Default: hidden, except for the Watch replay. */
  headless?: boolean;
  /** Stops it; the Items found so far are kept. */
  signal?: AbortSignal;
}

/** With `readPaths`, the comparison with the marked values covers every entry: only for checking selectors. */
type ComparingOptions = ReplayRecordingOptions & { readPaths?: boolean };

/** What an Unattended test or a Replay did, in plain words. `describeReplay` turns it into lines for a person. */
export interface ReplaySummary {
  /** It ran, found Items (Unattended test) and they match the marked values. */
  ok: boolean;
  items: Item[];
  /** Highest page number it reached. */
  pages: number;
  /** Address of each page of the List it read, in order: where the Next-page control really led. */
  pageUrls: string[];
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
  /** Id of the step it failed at. */
  failedStep?: string;
  /** The website did not serve an address the Workflow opens. */
  refusedByWebsite?: boolean;
  /** Things to look at that did not stop it: from compiling, and from the Replay (such as no Items extracted). */
  warnings: string[];
  /** Selectors that found nothing this time, where another one of the same step did. */
  staleSelectors: Selector[];
  /** The Workflow it ran, without the selectors it showed to be out of date. */
  workflow?: Workflow;
}

/** Compiles the folder's Recording with its real market and source and keeps the Workflow, without replaying it. */
export function compileRecording(folder: RecordingFolder): CompiledRecording {
  const compiled = compile(folder, folder.recording());
  return compiled.ok ? { ...compiled, workflow: folder.saveWorkflow(compiled.workflow) } : compiled;
}

/** How many Items show that a Workflow works: two pages' worth. */
export const unattendedItemLimit = (recording: Recording): number => Math.max(20, 2 * (recording.annotations.list?.count ?? 10));

/**
 * The Unattended test: compiles the folder's Recording with its real market and source (unless `savedWorkflow`), keeps the Workflow, replays it
 * hidden, as a scheduled Replay runs, and keeps the result and its Items in the folder. `signal` stops it.
 */
export async function runUnattendedTest(folder: RecordingFolder, opts: ReplayRecordingOptions = {}): Promise<ReplaySummary> {
  const recording = folder.recording();
  const saved = opts.savedWorkflow ? folder.workflow() : undefined;
  const compiled: CompiledRecording = saved ? { ok: true, workflow: saved, warnings: [] } : compile(folder, recording);
  let summary: ReplaySummary;
  if (!compiled.ok) summary = failed(compiled.error, compiled.warnings);
  else {
    if (!saved) folder.saveWorkflow(compiled.workflow);
    const maxItems = opts.maxItems ?? unattendedItemLimit(recording);
    summary = await replayAndCompare(compiled.workflow, recording, { ...opts, maxItems, watch: false });
    dropStaleSelectors(folder, summary);
    summary.warnings = [...compiled.warnings, ...summary.warnings];
    if (!summary.error && !summary.items.length) summary.error = "The Unattended test found no Items.";
    summary.ok = !summary.error;
  }
  const { ok, pages, capped, warnings } = summary;
  const result = { ok, records: summary.items.length, pages, capped, warnings };
  folder.saveUnattendedTest(summary.error ? { ...result, error: summary.error } : result);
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
  // The person approves what the Watch replay shows, so it counts again what the agent was asked about.
  const readPaths = opts.watch === true && acceptedProposal(folder, workflow) !== undefined;
  const summary = await replayAndCompare(workflow, recording, { ...opts, readPaths });
  dropStaleSelectors(folder, summary);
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
type ReplayWorkflowOptions = ComparingOptions & { comparedWith?: Recording };

export function replayWorkflow(workflow: Workflow, opts: ReplayWorkflowOptions = {}): Promise<ReplaySummary> {
  return replayAndCompare(workflow, opts.comparedWith, opts);
}

export interface ReplayLine {
  text: string;
  /** It holds, or may hold, words of the website: a marked value, or why a step failed. */
  isFromWebsite: boolean;
}

/** Plain-English lines describing an Unattended test or a Replay, the same wording everywhere. */
export const describeReplay = (s: ReplaySummary): string[] => replayLines(s).map((line) => line.text);

/** The same lines, each with whose words they are: an agent gets those of the website as quoted data. */
export function replayLines(s: ReplaySummary): ReplayLine[] {
  const lines: ReplayLine[] = [];
  const own = (text: string) => lines.push({ text, isFromWebsite: false });
  const website = (text: string) => lines.push({ text, isFromWebsite: true });
  if (s.endReason) {
    const n = `${s.items.length}${s.capped ? "+" : ""}`;
    own(`${n} Item${n === "1" ? "" : "s"} from ${s.pages} page${s.pages === 1 ? "" : "s"} in ${(s.durationMs / 1000).toFixed(1)} s`);
    own(`Ended: ${s.endedText}`);
  }
  if (s.comparison) {
    if (s.comparison.ok) own(`✓ your ${s.comparison.checked} marked Items match`);
    for (const k of s.comparison.missing) website(`✗ marked Item ${k ?? "(no key)"} was not found`);
    for (const m of s.comparison.mismatches) website(`✗ ${m.field}: expected ${JSON.stringify(m.expected)}, got ${JSON.stringify(m.actual)}`);
  }
  // Once a Replay has ended, what is wrong with its Items is said in our own words; what stopped it may quote the page.
  if (s.error) (s.endReason ? own : website)(`✗ ${s.error}`);
  for (const w of s.warnings) own(`warning: ${w}`);
  return lines;
}

// ── Inside ──────────────────────────────────────────────────────────────────

export type CompiledRecording = { ok: true; workflow: Workflow; warnings: string[] } | { ok: false; error: string; warnings: string[] };

/** Compiles the Recording with the market and source the person gave; folders without them get the placeholders. */
function compile(folder: RecordingFolder, recording: Recording): CompiledRecording {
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
  return { ok: false, items: [], pages: 0, pageUrls: [], durationMs: 0, endedText: "It did not run.", capped: false, error, warnings, staleSelectors: [] };
}

/** True when the Replay found the marked rows, so the selectors it used are the right ones. */
const hasMarkedItems = ({ comparison }: ReplaySummary): boolean => !!comparison?.ok && comparison.checked > 0;

/** The accepted Proposal of exactly this version of the Workflow. */
export function acceptedProposal(folder: RecordingFolder, workflow: Workflow): ProposalRecord["accepted"] {
  const accepted = folder.proposal()?.accepted;
  return accepted?.workflowHash === hashWorkflow(workflow) ? accepted : undefined;
}

/** True while the folder's Workflow may still change: nobody has approved it, or edited it since this version. */
function isStillDraft(folder: RecordingFolder, version: Workflow): boolean {
  const saved = folder.workflow();
  return !!saved && !folder.isApproved() && hashWorkflow(saved) === hashWorkflow(version);
}

/** Drops the selectors this Replay showed to be out of date from the folder's Workflow, and from the summary's. */
function dropStaleSelectors(folder: RecordingFolder, summary: ReplaySummary): void {
  const { staleSelectors, workflow } = summary;
  if (!workflow || !staleSelectors.length) return;
  if (!hasMarkedItems(summary) || !isStillDraft(folder, workflow)) return;
  const stale = new Set(staleSelectors.map((selector) => JSON.stringify(selector)));
  const strategies = workflow.strategies.map((strategy) => ({ ...strategy, steps: withoutSelectors(strategy.steps, stale) }));
  const isProposed = acceptedProposal(folder, workflow) !== undefined;
  summary.workflow = folder.saveWorkflow({ ...workflow, strategies });
  // A Proposal gives one selector each, and a step keeps its last one: the new version still has all of them.
  if (isProposed) folder.moveAcceptedProposal(summary.workflow);
}

/** The same steps without the `stale` selectors (as JSON). A step always keeps at least one. */
function withoutSelectors(steps: readonly WorkflowStep[], stale: ReadonlySet<string>): WorkflowStep[] {
  const keepCurrent = (selectors: Selector[]) => {
    const left = selectors.filter((selector) => !stale.has(JSON.stringify(selector)));
    return left.length ? left : selectors;
  };
  return steps.map((step) => {
    const kept = { ...step };
    if ("selectors" in kept && kept.selectors) kept.selectors = keepCurrent(kept.selectors);
    if ("itemSelectors" in kept) kept.itemSelectors = keepCurrent(kept.itemSelectors);
    if ("steps" in kept) kept.steps = withoutSelectors(kept.steps, stale);
    return kept;
  });
}

/** What the Replay has reached so far, counted from its events. */
interface ReplayProgress {
  pages: number;
  pageUrls: string[];
  found: number;
  lastPageWhy: string;
}

/** The executor's options for these, counting pages and Items into `progress` as the events come in. */
function executorOptions(opts: ComparingOptions, progress: ReplayProgress): ReplayOptions {
  const replayOpts: ReplayOptions = {
    headless: opts.headless ?? !opts.watch,
    onEvent: (e) => {
      opts.onEvent?.(e);
      if (e.type === "end") progress.lastPageWhy = e.reason;
      if (e.type === "page") {
        progress.pages = Math.max(progress.pages, e.page);
        progress.pageUrls.push(e.url);
      } else if (e.type === "item") progress.found += 1;
      else return;
      opts.onProgress?.({ page: progress.pages, items: progress.found });
    },
  };
  if (opts.maxItems !== undefined) replayOpts.maxItems = opts.maxItems;
  if (opts.channel) replayOpts.channel = opts.channel;
  if (opts.watch) replayOpts.watch = true;
  if (opts.readPaths) replayOpts.readPaths = true;
  if (opts.signal) replayOpts.signal = opts.signal;
  return replayOpts;
}

/** Why the Replay ended, in plain words. */
function endedText(ended: EndReason, lastPageWhy: string, maxItems: number | undefined): string {
  return {
    "last-page": `Reached the last page (${lastPageWhy || "no next page"}).`,
    "max-pages": "Stopped at the page limit; there may be more.",
    "max-items": `Stopped at the ${maxItems}-Item limit; there may be more.`,
    complete: "Done.",
    stopped: "Stopped.",
  }[ended];
}

/** Compares the summary's Items with the Recording's marked values, and fails the summary when they differ. */
function compareWithMarked(summary: ReplaySummary, recording: Recording, { workflow, paths }: { workflow: Workflow; paths: ReplayResult["paths"] }): void {
  // With no Items there is nothing to compare: the "No items extracted" warning stands in for the comparison.
  if (!summary.items.length) return;
  // The marked Items are the first of the List, in order: a Replay cut off before the last of them cannot have it.
  const golden = summary.capped ? recording.golden.slice(0, summary.items.length) : recording.golden;
  summary.comparison = compareWithGolden(workflow, {
    items: summary.items,
    paths,
    golden,
    baseUrl: recording.annotations.list?.pageUrl ?? recording.finalUrl,
  });
  if (summary.comparison.ok) return;
  summary.ok = false;
  summary.error = "The Items found do not match the values you marked.";
}

/** Runs the Workflow and compares its Items with the marked values. */
async function replayAndCompare(
  workflow: Workflow,
  recording: Recording | undefined,
  opts: ComparingOptions,
): Promise<ReplaySummary> {
  const progress: ReplayProgress = { pages: 1, pageUrls: [], found: 0, lastPageWhy: "" };
  let result: Awaited<ReturnType<typeof replayInExecutor>>;
  try {
    result = await replayInExecutor(workflow, executorOptions(opts, progress));
  } catch (e) {
    const summary = { ...failed(`Replaying the Recording failed: ${e instanceof Error ? e.message : String(e)}`), workflow };
    if (!(e instanceof StepError)) return summary;
    return { ...summary, failedStep: e.stepId, refusedByWebsite: e instanceof SiteRefusedError };
  }
  const summary: ReplaySummary = {
    ok: true,
    items: result.items,
    pages: progress.pages,
    pageUrls: progress.pageUrls,
    durationMs: result.durationMs,
    endReason: result.ended,
    endedText: endedText(result.ended, progress.lastPageWhy, opts.maxItems),
    capped: result.ended === "max-items" || result.ended === "max-pages",
    warnings: result.warnings,
    staleSelectors: result.staleSelectors,
    workflow,
  };
  if (recording) compareWithMarked(summary, recording, { workflow, paths: result.paths });
  return summary;
}
