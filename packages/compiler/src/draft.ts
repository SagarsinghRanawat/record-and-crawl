/**
 * Rule-based draft compiler: Recording → Workflow, without any LLM (Phase 3).
 *
 *   recorded actions (before the first annotation)  → standard steps, each click/change preceded by a waitForElement
 *   2 marked list items                             → waitForElement on the list + forEach over its items
 *   marked fields                                   → extract (item-relative selectors inside the loop)
 *   document_url (filings) / fields marked "file"   → download
 *   next-page control                               → paginate(nextButton) around the loop
 *   annotations                                     → target fields, dedupe key
 * Phase 7 adds LLM help on top (fallbacks, cleanup, API strategy from the HAR).
 */
import {
  FLOW_FORMAT,
  validateFlow,
  type FieldSchema,
  type FieldExtraction,
  type FlowStep,
  type Issue,
  type RequestIdentity,
} from "@webcrawler/dsl";
import type { FieldMarkInput, RecordedActionInput, RecordingInput } from "./input.js";

export interface DraftOptions {
  /** ISO 3166-1 alpha-2, e.g. "GB". */
  country: string;
  sourceName: string;
  flowId?: string;
  /** User-Agent and extra headers for every run. Default: those used while recording. */
  request?: RequestIdentity;
  /** Upper bound for pagination. Default 100. */
  maxPages?: number;
}

export interface DraftResult {
  /** The draft flow (present even when invalid, so it can be inspected). */
  flow: Record<string, unknown>;
  valid: boolean;
  issues: Issue[];
  /** Things the compiler dropped or guessed, for the person reviewing the draft. */
  warnings: string[];
}

type FieldType = "string" | "date" | "number" | "url";

/** Filings: by name. Custom keys: a link address (href/src) or a file is a url, anything else a string. */
const fieldType = (f: FieldMarkInput, schema: FieldSchema): FieldType => {
  if (schema === "filings") return f.field === "document_url" ? "url" : f.field === "filing_date" || f.field === "period_end" ? "date" : "string";
  return f.file || f.attribute === "href" || f.attribute === "src" ? "url" : "string";
};

const transformsFor = (type: FieldType): FieldExtraction["transforms"] =>
  type === "url" ? ["trim", "absoluteUrl"] : type === "date" ? ["trim", "date"] : ["trim"];

export function slug(text: string, max = 40): string {
  return (
    text
      .toLowerCase()
      .normalize("NFKD")
      .replace(/\p{M}/gu, "") // drop accents (combining marks) split off by NFKD
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, max)
      .replace(/-+$/g, "") || "step"
  );
}

function defaultFlowId(url: string): string {
  const u = new URL(url);
  const host = u.hostname.replace(/^www\./, "");
  const first = u.pathname.split("/").filter(Boolean)[0] ?? "";
  return slug(`${host}-${first}`, 64);
}

function sameSelectors(a: unknown, b: unknown): boolean {
  const flat = (s: unknown) => (Array.isArray(s) ? s.map((x) => JSON.stringify(x)) : []);
  const A = new Set(flat(a));
  return flat(b).some((x) => A.has(x));
}

export function compileDraft(recording: RecordingInput, opts: DraftOptions): DraftResult {
  const warnings: string[] = [];
  const ids = new Set<string>();
  const id = (base: string) => {
    let candidate = slug(base, 56);
    for (let n = 2; ids.has(candidate); n++) candidate = `${slug(base, 52)}-${n}`;
    ids.add(candidate);
    return candidate;
  };

  const a = recording.annotations;

  const schema: FieldSchema = a.schema ?? "filings";
  const annotationTimes = [a.list?.at, a.nextPage?.at, ...a.fields.map((f) => f.at)].filter((t): t is number => t !== undefined);
  const cutoff = annotationTimes.length ? Math.min(...annotationTimes) : Infinity;

  // ── Navigation steps from recorded actions ────────────────────────────────
  const steps: FlowStep[] = [
    {
      id: id("set-viewport"),
      type: "setViewport",
      width: recording.viewport.width,
      height: recording.viewport.height,
      deviceScaleFactor: 1,
      isMobile: false,
      hasTouch: false,
      isLandscape: false,
    },
  ];

  const label = (act: RecordedActionInput) =>
    act.label || ("fingerprint" in act.step ? act.step.fingerprint.text : undefined) || act.step.type;

  for (const act of recording.actions) {
    const s = act.step;
    if (act.at > cutoff && act.seq !== 1) {
      warnings.push(`dropped ${s.type} #${act.seq} ("${label(act)}"): recorded after annotation started`);
      continue;
    }
    if (s.type === "click" && a.nextPage && sameSelectors(s.selectors, a.nextPage.selectors)) {
      warnings.push(`dropped click #${act.seq} on the next-page control: pagination handles it`);
      continue;
    }
    if (s.type === "click" && s.interactive === false && !s.assertedEvents) {
      warnings.push(`dropped click #${act.seq} ("${label(act)}"): not on a link, button or control, and nothing happened`);
      continue;
    }
    switch (s.type) {
      case "navigate":
        steps.push({ id: id(act.seq === 1 ? `open-${new URL(s.url).pathname.split("/").filter(Boolean).pop() ?? "page"}` : `go-${s.url}`), type: "navigate", url: s.url });
        break;
      case "click":
        steps.push({ id: id(`wait-${label(act)}`), type: "waitForElement", selectors: s.selectors });
        steps.push({
          id: id(`click-${label(act)}`),
          type: "click",
          selectors: s.selectors,
          fingerprint: s.fingerprint,
          offsetX: s.offsetX,
          offsetY: s.offsetY,
          ...(s.assertedEvents ? { assertedEvents: s.assertedEvents } : {}),
        });
        break;
      case "hover":
        steps.push({ id: id(`wait-${label(act)}`), type: "waitForElement", selectors: s.selectors });
        steps.push({ id: id(`hover-${label(act)}`), type: "hover", selectors: s.selectors, fingerprint: s.fingerprint });
        break;
      case "change":
        steps.push({ id: id(`wait-${label(act)}`), type: "waitForElement", selectors: s.selectors });
        steps.push({ id: id(`fill-${label(act)}`), type: "change", selectors: s.selectors, fingerprint: s.fingerprint, value: s.value });
        break;
      case "keyDown":
      case "keyUp":
        steps.push({ id: id(`${s.type === "keyDown" ? "key-down" : "key-up"}-${s.key}`), type: s.type, key: s.key });
        break;
    }
  }

  // ── Extraction ────────────────────────────────────────────────────────────
  const extraction = (f: FieldMarkInput, relative: boolean): FieldExtraction => {
    const e: FieldExtraction = { field: f.field, transforms: transformsFor(fieldType(f, schema)) };
    const selectors = relative ? f.relativeSelectors : f.selectors;
    if (selectors && selectors.length) e.selectors = selectors;
    if (f.attribute) e.attribute = f.attribute;
    return e;
  };
  const itemFields = a.fields.filter((f) => f.inItem && a.list);
  const pageFields = a.fields.filter((f) => !(f.inItem && a.list));
  // Files to download: filings' document_url, or the custom fields marked "file" (the first one is the primary file).
  const files = [...new Set(a.fields.filter((f) => (schema === "filings" ? f.field === "document_url" : f.file)).map((f) => f.field))];

  const recordSteps: FlowStep[] = [];
  if (pageFields.length) recordSteps.push({ id: id("extract-page-fields"), type: "extract", fields: pageFields.map((f) => extraction(f, false)) });
  if (itemFields.length) recordSteps.push({ id: id("extract-item-fields"), type: "extract", scope: "item", fields: itemFields.map((f) => extraction(f, true)) });
  files.forEach((field, i) =>
    recordSteps.push({ id: id(schema === "filings" ? "download-document" : `download-${field}`), type: "download", field, role: i === 0 ? "primary" : "attachment" }),
  );

  if (!a.fields.length) warnings.push("no fields were marked; the flow extracts nothing");

  let body: FlowStep[];
  if (a.list) {
    steps.push({ id: id("wait-list"), type: "waitForElement", selectors: a.list.itemSelectors, operator: ">=", count: 1 });
    body = [{ id: id("each-item"), type: "forEach", itemSelectors: a.list.itemSelectors, fingerprint: a.list.items[0]!.fingerprint, as: "item", steps: recordSteps }];
  } else {
    warnings.push("no list was marked; extracting a single record from the page");
    body = recordSteps;
  }
  if (a.nextPage) {
    steps.push({
      id: id("pages"),
      type: "paginate",
      strategy: "nextButton",
      selectors: a.nextPage.selectors,
      fingerprint: a.nextPage.fingerprint,
      maxPages: opts.maxPages ?? 100,
      steps: body,
    });
  } else {
    if (a.list) warnings.push("a list was marked but no next-page control; only the first page will be crawled");
    steps.push(...body);
  }

  // ── Flow document ─────────────────────────────────────────────────────────
  const byName = new Map(a.fields.map((f) => [f.field, f]));
  const fieldNames = [...byName.keys()];
  if (schema === "filings" && !fieldNames.includes("document_url")) warnings.push("document_url was not marked; mark the document link and re-record");
  const target: Record<string, unknown> = {
    schema,
    fields: fieldNames.map((name) => ({
      name,
      type: fieldType(byName.get(name)!, schema),
      // Filings: root fields are required. Custom keys are all optional (a missing value is not an error).
      required: schema === "filings" && !name.startsWith("extra_info."),
    })),
    newestFirst: false,
  };
  if (schema === "filings") target.dedupeKey = a.dedupeKey ?? (fieldNames.includes("filing_id") ? "filing_id" : "document_url");
  else if (a.dedupeKey) target.dedupeKey = a.dedupeKey;

  const flowId = opts.flowId ?? defaultFlowId(recording.startUrl);
  // The identity given in the options wins over the one used while recording.
  const request = opts.request ?? recording.request;
  const flow: Record<string, unknown> = {
    flowFormat: FLOW_FORMAT,
    flowId,
    version: 1,
    title: recording.title || flowId,
    source: { country: opts.country, name: opts.sourceName, url: recording.startUrl },
    target,
    ...(request ? { request } : {}),
    ...(recording.selectorAttribute ? { selectorAttribute: recording.selectorAttribute } : {}),
    strategies: [{ id: "ui", kind: "ui", steps }],
  };

  const result = validateFlow(flow);
  return result.ok
    ? { flow: result.flow as unknown as Record<string, unknown>, valid: true, issues: [], warnings }
    : { flow, valid: false, issues: result.issues, warnings };
}
