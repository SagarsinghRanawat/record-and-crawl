/**
 * Compares replayed Items with the golden values captured during the Recording. Golden values are raw page values, so the
 * Workflow's own regex + transforms are applied to them first; then each golden Item is found by its dedupe key, or,
 * when the Workflow has none (custom schema), as the replayed Item that agrees with it on the most fields.
 */
import { createHash } from "node:crypto";
import type { FieldExtraction, Workflow, WorkflowStep } from "@webcrawler/dsl";
import type { ItemValues } from "./replay.js";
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
}

function extractions(workflow: Workflow): Map<string, FieldExtraction> {
  const out = new Map<string, FieldExtraction>();
  const walk = (steps: WorkflowStep[]) => {
    for (const s of steps) {
      if (s.type === "extract") for (const f of s.fields) if (!out.has(f.field)) out.set(f.field, f);
      if ("steps" in s) walk(s.steps);
    }
  };
  workflow.strategies.forEach((s) => walk(s.steps));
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

export function compareWithGolden(workflow: Workflow, items: ItemValues[], golden: ItemValues[], baseUrl?: string): GoldenReport {
  const key = workflow.target.dedupeKey;
  const report: GoldenReport = { ok: true, checked: golden.length, missing: [], mismatches: [] };
  for (const g of golden) {
    const expected = expectedFromGolden(workflow, g, baseUrl);
    const label = key !== undefined ? (expected[key] ?? null) : (Object.values(expected).find((v) => v) ?? null);
    const actual = key !== undefined ? items.find((r) => r[key] === expected[key]) : bestMatch(items, expected);
    if (!actual) {
      report.missing.push(label);
      continue;
    }
    for (const [field, value] of Object.entries(expected)) {
      if (actual[field] !== value) report.mismatches.push({ key: label, field, expected: value, actual: actual[field] });
    }
  }
  report.ok = report.missing.length === 0 && report.mismatches.length === 0;
  return report;
}
