/**
 * Compares replayed records with the golden values captured while recording. Golden values are raw page values, so the
 * flow's own regex + transforms are applied to them first; then each golden record is found by its dedupe key.
 */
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

export function compareWithGolden(flow: Flow, records: RecordValues[], golden: RecordValues[], baseUrl?: string): GoldenReport {
  const key = flow.target.dedupeKey;
  const report: GoldenReport = { ok: true, checked: golden.length, missing: [], mismatches: [] };
  for (const g of golden) {
    const expected = expectedFromGolden(flow, g, baseUrl);
    const actual = records.find((r) => r[key] === expected[key]);
    if (!actual) {
      report.missing.push(expected[key] ?? null);
      continue;
    }
    for (const [field, value] of Object.entries(expected)) {
      if (actual[field] !== value) report.mismatches.push({ key: expected[key] ?? null, field, expected: value, actual: actual[field] });
    }
  }
  report.ok = report.missing.length === 0 && report.mismatches.length === 0;
  return report;
}
