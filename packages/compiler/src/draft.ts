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
  defaultDedupeKey,
  WORKFLOW_FORMAT,
  validateWorkflow,
  type FieldSchema,
  type FieldExtraction,
  type WorkflowStep,
  type Issue,
  type RequestIdentity,
} from "@webcrawler/dsl";
import type { FieldMarkInput, RecordedActionInput, RecordedStepInput, RecordingInput } from "./input.js";

export interface DraftOptions {
  /** ISO 3166-1 alpha-2, e.g. "GB". */
  country: string;
  sourceName: string;
  /** The Workflow's id. Default: made from the start address. */
  workflowId?: string;
  /** User-Agent and extra headers for every Replay. Default: those used during the Recording. */
  request?: RequestIdentity;
  /** Upper bound for pagination. Default 100. */
  maxPages?: number;
}

export interface DraftResult {
  /** The draft Workflow (present even when invalid, so it can be inspected). */
  workflow: Record<string, unknown>;
  valid: boolean;
  issues: Issue[];
  /** Things the compiler dropped or guessed, for the person reviewing the draft. */
  warnings: string[];
}

type FieldType = "string" | "date" | "number" | "url";

const FILINGS_FIELD_TYPES: Readonly<Record<string, FieldType>> = { document_url: "url", filing_date: "date", period_end: "date" };

const isLinkOrFile = (f: FieldMarkInput): boolean => Boolean(f.file) || f.attribute === "href" || f.attribute === "src";

/** Filings: by name. Custom keys: a link address (href/src) or a file is a url, anything else a string. */
const fieldType = (f: FieldMarkInput, schema: FieldSchema): FieldType => {
  if (schema === "filings") return FILINGS_FIELD_TYPES[f.field] ?? "string";
  return isLinkOrFile(f) ? "url" : "string";
};

const FIELD_TRANSFORMS: Readonly<Record<FieldType, FieldExtraction["transforms"]>> = {
  url: ["trim", "absoluteUrl"],
  date: ["trim", "date"],
  string: ["trim"],
  number: ["trim"],
};

const transformsFor = (type: FieldType): FieldExtraction["transforms"] => FIELD_TRANSFORMS[type];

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

function defaultWorkflowId(url: string): string {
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

interface DraftContext {
  id: IdAllocator;
  warnings: string[];
  schema: FieldSchema;
  annotations: RecordingInput["annotations"];
}

type IdAllocator = (base: string) => string;

type ClickStep = Extract<RecordedStepInput, { type: "click" }>;

interface WorkflowDocumentParts {
  recording: RecordingInput;
  opts: DraftOptions;
  target: Record<string, unknown>;
  steps: WorkflowStep[];
}

/** Keeps the switch exhaustive while a Recording with an action this version does not know is still compiled, without it. */
function skipUnknownAction(_action: never): WorkflowStep[] {
  void _action;
  return [];
}

function createIdAllocator(): IdAllocator {
  const ids = new Set<string>();
  return (base) => {
    let candidate = slug(base, 56);
    for (let n = 2; ids.has(candidate); n++) candidate = `${slug(base, 52)}-${n}`;
    ids.add(candidate);
    return candidate;
  };
}

/** The time of the first annotation: actions recorded after it are not navigation. */
function annotationCutoff(annotations: RecordingInput["annotations"]): number {
  const times = [annotations.list?.at, annotations.nextPage?.at, ...annotations.fields.map((f) => f.at)];
  const marked = times.filter((t): t is number => t !== undefined);
  return marked.length ? Math.min(...marked) : Infinity;
}

const label = (act: RecordedActionInput): string =>
  act.label || ("fingerprint" in act.step ? act.step.fingerprint.text : undefined) || act.step.type;

function viewportStep(recording: RecordingInput, id: IdAllocator): WorkflowStep {
  return {
    id: id("set-viewport"),
    type: "setViewport",
    width: recording.viewport.width,
    height: recording.viewport.height,
    deviceScaleFactor: 1,
    isMobile: false,
    hasTouch: false,
    isLandscape: false,
  };
}

/** Why an action adds no step, or undefined when it does. */
function dropReason(ctx: DraftContext, act: RecordedActionInput, cutoff: number): string | undefined {
  const s = act.step;
  const { nextPage } = ctx.annotations;
  if (act.at > cutoff && act.seq !== 1) return `dropped ${s.type} #${act.seq} ("${label(act)}"): recorded after annotation started`;
  if (s.type === "click" && nextPage && sameSelectors(s.selectors, nextPage.selectors)) {
    return `dropped click #${act.seq} on the next-page control: pagination handles it`;
  }
  if (s.type === "click" && s.interactive === false && !s.assertedEvents) {
    return `dropped click #${act.seq} ("${label(act)}"): not on a link, button or control, and nothing happened`;
  }
  return undefined;
}

function navigateStepId(seq: number, url: string): string {
  if (seq !== 1) return `go-${url}`;
  return `open-${new URL(url).pathname.split("/").filter(Boolean).pop() ?? "page"}`;
}

function clickSteps(ctx: DraftContext, act: RecordedActionInput, s: ClickStep): WorkflowStep[] {
  // A click in a dialog closes or answers a pop-up, which a site may show on one visit and not the next: the
  // Replay clicks it when it appears and goes on without it otherwise. Other clicks wait for their element.
  const wait: WorkflowStep[] = s.inDialog ? [] : [{ id: ctx.id(`wait-${label(act)}`), type: "waitForElement", selectors: s.selectors }];
  const click: WorkflowStep = {
    id: ctx.id(`click-${label(act)}`),
    type: "click",
    selectors: s.selectors,
    fingerprint: s.fingerprint,
    offsetX: s.offsetX,
    offsetY: s.offsetY,
    ...(s.assertedEvents ? { assertedEvents: s.assertedEvents } : {}),
    ...(s.inDialog ? { optional: true } : {}),
  };
  return [...wait, click];
}

function stepsForAction(ctx: DraftContext, act: RecordedActionInput): WorkflowStep[] {
  const s = act.step;
  switch (s.type) {
    case "navigate":
      return [{ id: ctx.id(navigateStepId(act.seq, s.url)), type: "navigate", url: s.url }];
    case "click":
      return clickSteps(ctx, act, s);
    case "hover":
      return [
        { id: ctx.id(`wait-${label(act)}`), type: "waitForElement", selectors: s.selectors },
        { id: ctx.id(`hover-${label(act)}`), type: "hover", selectors: s.selectors, fingerprint: s.fingerprint },
      ];
    case "change":
      return [
        { id: ctx.id(`wait-${label(act)}`), type: "waitForElement", selectors: s.selectors },
        { id: ctx.id(`fill-${label(act)}`), type: "change", selectors: s.selectors, fingerprint: s.fingerprint, value: s.value },
      ];
    case "keyDown":
    case "keyUp":
      return [{ id: ctx.id(`${s.type === "keyDown" ? "key-down" : "key-up"}-${s.key}`), type: s.type, key: s.key }];
    default:
      return skipUnknownAction(s);
  }
}

function navigationSteps(ctx: DraftContext, actions: RecordedActionInput[], cutoff: number): WorkflowStep[] {
  const steps: WorkflowStep[] = [];
  for (const act of actions) {
    const reason = dropReason(ctx, act, cutoff);
    if (reason) ctx.warnings.push(reason);
    else steps.push(...stepsForAction(ctx, act));
  }
  return steps;
}

function fieldExtraction(f: FieldMarkInput, relative: boolean, schema: FieldSchema): FieldExtraction {
  const e: FieldExtraction = { field: f.field, transforms: transformsFor(fieldType(f, schema)) };
  const selectors = relative ? f.relativeSelectors : f.selectors;
  if (selectors && selectors.length) e.selectors = selectors;
  if (f.attribute) e.attribute = f.attribute;
  return e;
}

/** Page fields, then item fields, then downloads. */
function extractionSteps(ctx: DraftContext): WorkflowStep[] {
  const { annotations: a, schema } = ctx;
  const itemFields = a.fields.filter((f) => f.inItem && a.list);
  const pageFields = a.fields.filter((f) => !(f.inItem && a.list));
  // Files to download: filings' document_url, or the custom fields marked "file" (the first one is the primary file).
  const files = [...new Set(a.fields.filter((f) => (schema === "filings" ? f.field === "document_url" : f.file)).map((f) => f.field))];

  const steps: WorkflowStep[] = [];
  if (pageFields.length) {
    steps.push({ id: ctx.id("extract-page-fields"), type: "extract", fields: pageFields.map((f) => fieldExtraction(f, false, schema)) });
  }
  if (itemFields.length) {
    steps.push({ id: ctx.id("extract-item-fields"), type: "extract", scope: "item", fields: itemFields.map((f) => fieldExtraction(f, true, schema)) });
  }
  files.forEach((field, i) => {
    const stepId = ctx.id(schema === "filings" ? "download-document" : `download-${field}`);
    steps.push({ id: stepId, type: "download", field, role: i === 0 ? "primary" : "attachment" });
  });
  return steps;
}

/** The wait for the marked list (when there is one) and the loop over its items around the extraction steps. */
function listSteps(ctx: DraftContext, recordSteps: WorkflowStep[]): { before: WorkflowStep[]; body: WorkflowStep[] } {
  const { list } = ctx.annotations;
  if (!list) {
    ctx.warnings.push("no list was marked; extracting a single Item from the page");
    return { before: [], body: recordSteps };
  }
  const wait: WorkflowStep = { id: ctx.id("wait-list"), type: "waitForElement", selectors: list.itemSelectors, operator: ">=", count: 1 };
  const eachItem: WorkflowStep = {
    id: ctx.id("each-item"),
    type: "forEach",
    itemSelectors: list.itemSelectors,
    fingerprint: list.items[0]!.fingerprint,
    as: "item",
    steps: recordSteps,
  };
  return { before: [wait], body: [eachItem] };
}

function crawlSteps(ctx: DraftContext, recordSteps: WorkflowStep[], maxPages: number | undefined): WorkflowStep[] {
  const { list, nextPage } = ctx.annotations;
  const { before, body } = listSteps(ctx, recordSteps);
  if (nextPage) {
    const pages: WorkflowStep = {
      id: ctx.id("pages"),
      type: "paginate",
      strategy: "nextButton",
      selectors: nextPage.selectors,
      fingerprint: nextPage.fingerprint,
      maxPages: maxPages ?? 100,
      steps: body,
    };
    return [...before, pages];
  }
  if (list) ctx.warnings.push("a list was marked but no next-page control; only the first page will be crawled");
  return [...before, ...body];
}

function draftTarget(ctx: DraftContext): Record<string, unknown> {
  const { annotations: a, schema } = ctx;
  const byName = new Map(a.fields.map((f) => [f.field, f]));
  const fieldNames = [...byName.keys()];
  if (schema === "filings" && !fieldNames.includes("document_url")) {
    ctx.warnings.push("document_url was not marked; mark the document link and make the Recording again");
  }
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
  const dedupeKey = a.dedupeKey ?? defaultDedupeKey(schema, fieldNames);
  if (dedupeKey) target.dedupeKey = dedupeKey;
  return target;
}

function workflowDocument({ recording, opts, target, steps }: WorkflowDocumentParts): Record<string, unknown> {
  // `flowId` is the key a saved Workflow file uses, so the value keeps that name.
  const flowId = opts.workflowId ?? defaultWorkflowId(recording.startUrl);
  // The identity given in the options wins over the one used while recording.
  const request = opts.request ?? recording.request;
  return {
    flowFormat: WORKFLOW_FORMAT,
    flowId,
    version: 1,
    title: recording.title || flowId,
    source: { country: opts.country, name: opts.sourceName, url: recording.startUrl },
    target,
    ...(request ? { request } : {}),
    ...(recording.selectorAttribute ? { selectorAttribute: recording.selectorAttribute } : {}),
    strategies: [{ id: "ui", kind: "ui", steps }],
  };
}

export function compileDraft(recording: RecordingInput, opts: DraftOptions): DraftResult {
  const annotations = recording.annotations;
  const ctx: DraftContext = { id: createIdAllocator(), warnings: [], schema: annotations.schema ?? "filings", annotations };
  const cutoff = annotationCutoff(annotations);

  const steps: WorkflowStep[] = [viewportStep(recording, ctx.id)];
  steps.push(...navigationSteps(ctx, recording.actions, cutoff));
  const recordSteps = extractionSteps(ctx);
  if (!annotations.fields.length) ctx.warnings.push("no fields were marked; the Workflow extracts nothing");
  steps.push(...crawlSteps(ctx, recordSteps, opts.maxPages));

  const target = draftTarget(ctx);
  const workflow = workflowDocument({ recording, opts, target, steps });

  const result = validateWorkflow(workflow);
  const draft = result.ok ? (result.workflow as unknown as Record<string, unknown>) : workflow;
  return { workflow: draft, valid: result.ok, issues: result.ok ? [] : result.issues, warnings: ctx.warnings };
}
