/**
 * Compares replayed Items with the golden values captured during the Recording. Golden values are raw page values, so the
 * Workflow's own regex + transforms are applied to them first; then each golden Item is found by its dedupe key, or,
 * when the Workflow has none (custom schema), as the replayed Item that agrees with it on the most fields. When the
 * Replay noted where it read, every other entry is then held against the entries of those Items.
 */
import { createHash } from "node:crypto";
import type { FieldExtraction, Workflow, WorkflowStep } from "@webcrawler/dsl";
import { findInEntries, type EntryFinding } from "./entry-findings.js";
import type { ItemValues, ReplayResult } from "./replay.js";
import { applyRegex, applyTransforms } from "./transforms.js";

export interface GoldenMismatch {
  key: string | null;
  field: string;
  expected: string | null;
  actual: string | null | undefined;
}

export interface GoldenReport {
  ok: boolean;
  checked: number;
  /** Golden Items whose dedupe key was not found among the replayed Items. */
  missing: (string | null)[];
  mismatches: GoldenMismatch[];
  /** What stands out in all the entries. Only when the golden Items were found and the Replay noted where it read. */
  findings?: EntryFinding[];
}

function addFields(fields: FieldExtraction[], out: Map<string, FieldExtraction>): void {
  for (const f of fields) {
    if (!out.has(f.field)) out.set(f.field, f);
  }
}

function collectExtractions(steps: WorkflowStep[], out: Map<string, FieldExtraction>): void {
  for (const s of steps) {
    if (s.type === "extract") addFields(s.fields, out);
    if ("steps" in s) collectExtractions(s.steps, out);
  }
}

function extractions(workflow: Workflow): Map<string, FieldExtraction> {
  const out = new Map<string, FieldExtraction>();
  for (const s of workflow.strategies) collectExtractions(s.steps, out);
  return out;
}

export function expectedFromGolden(workflow: Workflow, golden: ItemValues, baseUrl = workflow.source.url): ItemValues {
  const ex = extractions(workflow);
  return Object.fromEntries(
    Object.entries(golden).map(([field, raw]) => {
      const f = ex.get(field);
      return [field, f ? applyTransforms(applyRegex(raw, f.regex), f.transforms, baseUrl) : raw];
    }),
  );
}

/**
 * Identity of an Item across Replays: its dedupe key's value, or (no dedupe key) a hash of all its target field values.
 */
export function itemKey(workflow: Workflow, item: ItemValues): string {
  const key = workflow.target.dedupeKey;
  if (key !== undefined) return item[key] ?? "";
  const values = workflow.target.fields.map((f) => [f.name, item[f.name] ?? null]);
  return createHash("sha256").update(JSON.stringify(values)).digest("hex").slice(0, 32);
}

/** Without a dedupe key: the Item agreeing with `expected` on the most fields (at least one). */
function bestMatch(items: ItemValues[], expected: ItemValues): ItemValues | undefined {
  let best: ItemValues | undefined;
  let score = 0;
  for (const r of items) {
    const s = Object.entries(expected).filter(([k, v]) => v !== null && r[k] === v).length;
    if (s > score) [best, score] = [r, s];
  }
  return best;
}

export interface GoldenComparison {
  items: ItemValues[];
  golden: ItemValues[];
  baseUrl?: string;
  paths?: ReplayResult["paths"];
}

/** One golden Item (as expected) and the replayed Item it was matched with, if any. */
interface Match {
  label: string | null;
  expected: ItemValues;
  actual: ItemValues | undefined;
}

function compareOne(workflow: Workflow, expected: ItemValues, items: ItemValues[]): Match {
  const key = workflow.target.dedupeKey;
  if (key === undefined) {
    return { label: Object.values(expected).find((v) => v) ?? null, expected, actual: bestMatch(items, expected) };
  }
  return { label: expected[key] ?? null, expected, actual: items.find((r) => r[key] === expected[key]) };
}

function mismatchesOf(match: Match, actual: ItemValues): GoldenMismatch[] {
  return Object.entries(match.expected)
    .filter(([field, value]) => actual[field] !== value)
    .map(([field, value]) => ({ key: match.label, field, expected: value, actual: actual[field] }));
}

export function compareWithGolden(workflow: Workflow, run: GoldenComparison): GoldenReport {
  // The recorder leaves out a value it does not know. An Item without any has nothing to be found by.
  const golden = run.golden.filter((item) => Object.keys(item).length > 0);
  const report: GoldenReport = { ok: true, checked: golden.length, missing: [], mismatches: [] };
  const matches: Match[] = [];
  for (const g of golden) {
    const match = compareOne(workflow, expectedFromGolden(workflow, g, run.baseUrl), run.items);
    matches.push(match);
    if (match.actual) report.mismatches.push(...mismatchesOf(match, match.actual));
    else report.missing.push(match.label);
  }
  report.ok = report.missing.length === 0 && report.mismatches.length === 0;
  if (!report.ok || !run.paths?.size) return report;
  const entries = [...run.paths].map(([item, paths]) => ({ item, paths }));
  const candidates = matches.map((match) => ({
    known: match.expected,
    entries: entries.filter(({ item }) => mismatchesOf(match, item).length === 0),
  }));
  report.findings = findInEntries(entries, candidates);
  return report;
}
