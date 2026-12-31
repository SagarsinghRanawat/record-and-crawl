/**
 * What an agent needs to choose selectors: the markup of the marked entries and of others of the same List, on a fresh
 * visit. The Workflow's own steps lead to the page (ADR 0004), but its selector for the List does not decide whether the
 * entries are there, because it may already be out of date. The marked values do.
 */
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import type { Workflow } from "@webcrawler/dsl";
import { evaluateIsolated, onWorkflowPage } from "@webcrawler/executor";
import { z } from "zod";
import type { RecordingFolder } from "./folder.js";
import { stepsBeforeReading } from "./proposed-workflow.js";
import type { FieldAnnotation, Recording } from "./recording.js";

const ENTRIES_SCRIPT = readFileSync(new URL("../injected/entries.js", import.meta.url), "utf8").trimEnd();
const WORLD = "webcrawler-entries";
/** Longest markup given of one element, in characters. */
export const MAX_MARKUP = 4000;
const LOOK_AGAIN_MS = 350;
const DEFAULT_WAIT_MS = 30_000;

const AroundLine = z.object({ tag: z.string(), place: z.int(), of: z.int() });
const EntryMarkup = z.object({ place: z.int(), markup: z.string() });
const MarkedMarkup = z.object({
  /** The marked entries first, then a few others with the same tag beside them. Null without a List. */
  list: z
    .object({ around: z.array(AroundLine), count: z.int(), marked: z.array(EntryMarkup), others: z.array(EntryMarkup) })
    .nullable(),
  /** The marked Fields outside the List, each with the elements that hold its value. */
  fields: z.array(z.object({ name: z.string(), elements: z.array(z.object({ around: z.array(AroundLine), markup: z.string() })) })),
});
export type MarkedMarkup = z.infer<typeof MarkedMarkup>;

export type EntriesComparison = { status: "found"; url: string; markup: MarkedMarkup } | { status: "not-found"; url: string };

interface MarkedValue {
  name: string;
  attribute?: string | undefined;
  value: string;
}

/** Visits the website once, hidden, and reads the markup. Changes nothing in the folder. */
export function compareEntries(folder: RecordingFolder, opts: { signal?: AbortSignal } = {}): Promise<EntriesComparison> {
  const workflow = folder.workflow();
  if (!workflow) throw new Error(`Cannot compare the entries of ${folder.id}: it has no Workflow yet. Record it again.`);
  const expression = `(${ENTRIES_SCRIPT}).read(${JSON.stringify(whatToFind(folder.recording()))})`;
  return onWorkflowPage(stepsBeforeReading(workflow), { ...opts, headless: true }, async (page) => {
    const cdp = await page.context().newCDPSession(page);
    const markup = await readOnceThere(() => evaluateIsolated(cdp, { world: WORLD, expression }), waitFor(workflow));
    return markup ? { status: "found", url: page.url(), markup } : { status: "not-found", url: page.url() };
  });
}

const waitFor = (workflow: Workflow): number => workflow.timeout ?? DEFAULT_WAIT_MS;

/** The List may load after the page: looks again until the marked entries are there, or the time is up. */
async function readOnceThere(read: () => Promise<unknown>, timeoutMs: number): Promise<MarkedMarkup | undefined> {
  const giveUpAt = Date.now() + timeoutMs;
  for (;;) {
    const markup = MarkedMarkup.nullable().parse(await read());
    if (markup) return markup;
    if (Date.now() >= giveUpAt) return undefined;
    await sleep(LOOK_AGAIN_MS);
  }
}

/** The marked values, as the script in the page looks for them. */
function whatToFind({ annotations, golden }: Recording) {
  const inEntries = annotations.fields.filter((field) => field.inItem);
  const onPage = annotations.fields.filter((field) => !field.inItem);
  const entries = golden.map((values) => markedValues(inEntries, values)).filter((values) => values.length);
  const tag = annotations.list?.items[0]?.fingerprint.tag;
  return { list: tag && entries.length ? { tag, entries } : null, fields: markedValues(onPage, golden[0] ?? {}), limit: MAX_MARKUP };
}

/** Leaves out Fields without a value: there is nothing to find them by. */
function markedValues(fields: readonly FieldAnnotation[], values: Readonly<Record<string, string | null>>): MarkedValue[] {
  return fields.flatMap(({ field, attribute }) => {
    const value = values[field]?.trim();
    return value ? [{ name: field, attribute, value: attribute ? values[field]! : value }] : [];
  });
}
