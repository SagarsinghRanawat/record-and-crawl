/**
 * Compares replayed records with the golden values captured while recording. Golden values are raw page values, so the
 * flow's own regex + transforms are applied to them first; then each golden record is found by its dedupe key, or,
 * when the flow has none (custom schema), as the replayed record that agrees with it on the most fields.
 */
import { createHash } from "node:crypto";
import type { FieldExtraction, Flow, FlowStep } from "@webcrawler/dsl";
import type { RecordValues } from "./replay.js";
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
  /** Golden records whose dedupe key was not found among the replayed records. */
  missing: (string | null)[];
  mismatches: GoldenMismatch[];
}

function extractions(flow: Flow): Map<string, FieldExtraction> {
  const out = new Map<string, FieldExtraction>();
  const walk = (steps: FlowStep[]) => {
    for (const s of steps) {
      if (s.type === "extract") for (const f of s.fields) if (!out.has(f.field)) out.set(f.field, f);
      if ("steps" in s) walk(s.steps);
    }
  };
  flow.strategies.forEach((s) => walk(s.steps));
  return out;
}

export function expectedFromGolden(flow: Flow, golden: RecordValues, baseUrl = flow.source.url): RecordValues {
  const ex = extractions(flow);
  return Object.fromEntries(
    Object.entries(golden).map(([field, raw]) => {
      const f = ex.get(field);
      return [field, f ? applyTransforms(applyRegex(raw, f.regex), f.transforms, baseUrl) : raw];
    }),
  );
}

/**
 * Identity of a record across runs: its dedupe key's value, or (no dedupe key) a hash of all its target field values.
 */
export function recordKey(flow: Flow, record: RecordValues): string {
  const key = flow.target.dedupeKey;
  if (key !== undefined) return record[key] ?? "";
  const values = flow.target.fields.map((f) => [f.name, record[f.name] ?? null]);
  return createHash("sha256").update(JSON.stringify(values)).digest("hex").slice(0, 32);
}

/** Without a dedupe key: the record agreeing with `expected` on the most fields (at least one). */
function bestMatch(records: RecordValues[], expected: RecordValues): RecordValues | undefined {
  let best: RecordValues | undefined;
  let score = 0;
  for (const r of records) {
    const s = Object.entries(expected).filter(([k, v]) => v !== null && r[k] === v).length;
    if (s > score) [best, score] = [r, s];
  }
  return best;
}

export function compareWithGolden(flow: Flow, records: RecordValues[], golden: RecordValues[], baseUrl?: string): GoldenReport {
  const key = flow.target.dedupeKey;
  const report: GoldenReport = { ok: true, checked: golden.length, missing: [], mismatches: [] };
  for (const g of golden) {
    const expected = expectedFromGolden(flow, g, baseUrl);
    const label = key !== undefined ? (expected[key] ?? null) : (Object.values(expected).find((v) => v) ?? null);
    const actual = key !== undefined ? records.find((r) => r[key] === expected[key]) : bestMatch(records, expected);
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
