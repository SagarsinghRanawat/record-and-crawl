/**
 * What an agent needs to choose selectors: the markup of the marked entries and of others of the same List, on two visits,
 * each in a fresh session, so it can see which names change. It does not say what differs (ADR 0006). The Workflow's own
 * steps lead to the page (ADR 0004), but its selector for the List does not decide whether the entries are there, because it
 * may already be out of date. The marked values do.
 */
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import type { Workflow } from "@webcrawler/dsl";
import { DEFAULT_TIMEOUT_MS, evaluateIsolated, onWorkflowPage, SiteRefusedError, StepError } from "@webcrawler/executor";
import { z } from "zod";
import type { RecordingFolder } from "./folder.js";
import { inWindowIfRefused } from "./in-window.js";
import { stepsBeforeReading } from "./proposed-workflow.js";
import type { FieldAnnotation, Recording } from "./recording.js";

const ENTRIES_SCRIPT = readFileSync(new URL("../injected/entries.js", import.meta.url), "utf8").trimEnd();
const WORLD = "webcrawler-entries";
/** Longest markup given of one element, in characters. */
export const MAX_MARKUP = 4000;
const LOOK_AGAIN_MS = 350;
/** Once something fits: how long the page may take to show what fits better, such as the List itself below a "most read". */
const BETTER_FIT_WAIT_MS = 5000;

/** The opening tags of what is around an element, outermost first; `leftOut` counts the outermost ones not given. */
const Around = z.object({ leftOut: z.int(), tags: z.array(z.object({ tag: z.string(), place: z.int(), of: z.int() })) });
const EntryMarkup = z.object({ place: z.int(), markup: z.string() });
/** A place where the marks fit: the entries that hold the marked values, and a few others with the same tag beside them. */
const ListPlace = z.object({ around: Around, count: z.int(), fitting: z.array(EntryMarkup), others: z.array(EntryMarkup) });
const MarkedMarkup = z.object({
  /** Null without a List. More than one fit: the Recording does not tell which are the marked entries. */
  list: z.object({ fits: z.int().min(1), hasRecordedText: z.boolean(), places: z.array(ListPlace) }).nullable(),
  /** The marked Fields outside the List, each with how many elements hold its value, and the first few. */
  fields: z.array(z.object({ name: z.string(), count: z.int(), places: z.array(z.object({ around: Around, markup: z.string() })) })),
});
export type MarkedMarkup = z.infer<typeof MarkedMarkup>;

export interface Visit {
  url: string;
  /** Missing when the marked entries, or without a List the marked Fields, are not on the page. */
  markup?: MarkedMarkup;
}

type NotVisited =
  /** The website did not serve an address the Workflow opens. */
  | { status: "refused-by-website"; error: string }
  /** The Workflow's steps did not lead to the page: a step failed, or it was stopped. */
  | { status: "visit-failed"; error: string };

/** `openedWindow`: the website refused the hidden browser, so a visit was made again in a visible one. */
export type EntriesComparison = ({ status: "compared"; visits: readonly [Visit, Visit] } | NotVisited) & { openedWindow?: true };

interface MarkedValue {
  name: string;
  attribute?: string | undefined;
  value: string;
}

export interface CompareEntriesOptions {
  signal?: AbortSignal;
  /** True hides the visible window a refusal by the website would open. For tests. */
  headless?: boolean;
}

/** Visits the website twice, one after the other, hidden unless it refuses that. Changes nothing in the folder. */
export async function compareEntries(folder: RecordingFolder, opts: CompareEntriesOptions = {}): Promise<EntriesComparison> {
  const workflow = folder.workflow();
  if (!workflow) throw new Error(`Cannot compare the entries of ${folder.id}: it has no Workflow yet. Record it again.`);
  const expression = `(${ENTRIES_SCRIPT}).read(${JSON.stringify(whatToFind(folder.recording()))})`;
  const visit = () => inWindowIfRefused((headless) => visitEntries(workflow, expression, { ...opts, headless }), opts.headless);
  const first = await visit();
  if (first.status !== "visited") return first;
  const second = await visit();
  const opened = (first.openedWindow || second.openedWindow) && { openedWindow: true as const };
  if (second.status !== "visited") return { ...second, ...opened };
  return { status: "compared", visits: [first.visit, second.visit], ...opened };
}

type Visited = { status: "visited"; visit: Visit } | NotVisited;

async function visitEntries(workflow: Workflow, expression: string, opts: CompareEntriesOptions): Promise<Visited> {
  try {
    return await onWorkflowPage(stepsBeforeReading(workflow), opts, async (page) => {
      const cdp = await page.context().newCDPSession(page);
      const markup = await readOnceThere(() => evaluateIsolated(cdp, { world: WORLD, expression }), timeoutOf(workflow));
      return { status: "visited", visit: markup ? { url: page.url(), markup } : { url: page.url() } };
    });
  } catch (e) {
    if (opts.signal?.aborted) return { status: "visit-failed", error: "It was stopped." };
    if (e instanceof SiteRefusedError) return { status: "refused-by-website", error: e.message };
    if (e instanceof StepError) return { status: "visit-failed", error: e.message };
    throw e;
  }
}

const timeoutOf = (workflow: Workflow): number => workflow.timeout ?? DEFAULT_TIMEOUT_MS;

/** The List may load after the page: looks again until the marked entries are there, or the time is up. */
async function readOnceThere(read: () => Promise<unknown>, timeoutMs: number): Promise<MarkedMarkup | undefined> {
  let giveUpAt = Date.now() + timeoutMs;
  let hasFit = false;
  for (;;) {
    const markup = MarkedMarkup.nullable().parse(await read()) ?? undefined;
    if (markup && isClear(markup)) return markup;
    if (markup && !hasFit) giveUpAt = Math.min(giveUpAt, Date.now() + BETTER_FIT_WAIT_MS);
    hasFit ||= !!markup;
    if (Date.now() >= giveUpAt) return markup;
    await sleep(LOOK_AGAIN_MS);
  }
}

/** True when everything marked is there, and the entries are as they were recorded. */
const isClear = ({ list, fields }: MarkedMarkup): boolean =>
  (!list || (list.fits === 1 && list.hasRecordedText)) && fields.every((field) => field.count > 0);

/** The marked values, and what else the Recording knows about the marked entries, as the script in the page looks for them. */
function whatToFind({ annotations, golden }: Recording) {
  const inEntries = annotations.fields.filter((field) => field.inItem);
  const onPage = annotations.fields.filter((field) => !field.inItem);
  const marked = annotations.list?.items ?? [];
  const entries = marked.flatMap(({ fingerprint: { text = "", attributes = {} } }, i) => {
    const values = markedValues(inEntries, golden[i] ?? {});
    return values.length ? [{ values, text, attributes }] : [];
  });
  const tag = marked[0]?.fingerprint.tag;
  return { list: tag && entries.length ? { tag, entries } : null, fields: markedValues(onPage, golden[0] ?? {}), limit: MAX_MARKUP };
}

/** Leaves out Fields without a value: there is nothing to find them by. */
function markedValues(fields: readonly FieldAnnotation[], values: Readonly<Record<string, string | null>>): MarkedValue[] {
  return fields.flatMap(({ field, attribute }) => {
    const value = values[field]?.trim();
    return value ? [{ name: field, attribute, value: attribute ? values[field]! : value }] : [];
  });
}
