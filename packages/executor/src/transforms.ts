/** Value transforms for extracted fields. Deterministic: same input → same output on every machine. */
import type { FieldExtraction } from "@webcrawler/dsl";

type Transform = NonNullable<FieldExtraction["transforms"]>[number];

const pad = (n: number) => String(n).padStart(2, "0");

/** ISO date (YYYY-MM-DD). ISO-looking input keeps its date part; other text is parsed and formatted in local time. */
export function toIsoDate(value: string): string | null {
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const t = Date.parse(value);
  if (Number.isNaN(t)) return null;
  const d = new Date(t);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function toNumber(value: string): string | null {
  const cleaned = value.replace(/[^0-9.eE+-]/g, "");
  const n = Number(cleaned);
  return /\d/.test(cleaned) && Number.isFinite(n) ? String(n) : null;
}

function absoluteUrl(value: string, baseUrl: string): string | null {
  try {
    return new URL(value, baseUrl).href;
  } catch {
    return null; // not a URL: the field has no value
  }
}

export function applyTransforms(value: string | null, transforms: Transform[] | undefined, baseUrl: string): string | null {
  let v = value;
  for (const t of transforms ?? []) {
    if (v === null) return null;
    switch (t) {
      case "trim":
        v = v.replace(/\s+/g, " ").trim();
        break;
      case "lowercase":
        v = v.toLowerCase();
        break;
      case "uppercase":
        v = v.toUpperCase();
        break;
      case "number":
        v = toNumber(v);
        break;
      case "date":
        v = toIsoDate(v);
        break;
      case "absoluteUrl":
        v = absoluteUrl(v, baseUrl);
        break;
    }
  }
  return v;
}

/** Keeps the first capture group (or the whole match) of `regex`; null when it does not match. */
export function applyRegex(value: string | null, regex: string | undefined): string | null {
  if (value === null || regex === undefined) return value;
  const m = new RegExp(regex).exec(value);
  return m ? (m[1] ?? m[0]) : null;
}
