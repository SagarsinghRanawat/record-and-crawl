/**
 * Canonical Workflow schema (ADR 0001, Option A).
 *
 * - Standard steps mirror the Chrome DevTools Recorder step shapes (@puppeteer/replay `Schema`), extended with
 *   `id` (required; patches and heal events address steps by it), `mode` and `fingerprint`.
 * - Extension steps: forEach, paginate, extract, download, httpRequest.
 * - A Workflow holds one or more strategies (e.g. `api` then `ui`), tried in order by the executor.
 *
 * Templates: string values may reference `{{name}}` or `{{name.field}}`. Built-ins: `page`, `offset`, `cursor`;
 * plus each enclosing forEach's `as` variable and `record` (the Item being built; the variable keeps its old name `record`, which saved Workflows use).
 */
import { z } from "zod";
import { EXTRA_INFO_PREFIX, FIELD_SCHEMAS, WORKFLOW_FORMAT, MAX_TIMEOUT_MS } from "./constants.js";

// ── Shared pieces ────────────────────────────────────────────────────────────

export const StepId = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_-]{0,63}$/i, "step ids are 1-64 chars: letters, digits, _ or -, starting alphanumeric");

/** A selector string (css, `aria/`, `text/`, `xpath/`, `pierce/`) or a chain through shadow roots / ancestors. */
export const Selector = z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]);
/** Alternative selectors, tried in order. */
export const Selectors = z.array(Selector).min(1);

export const Fingerprint = z.strictObject({
  tag: z.string().min(1),
  text: z.string().optional(),
  attributes: z.record(z.string(), z.string()).optional(),
  /** Text of the closest stable label/heading, for relative matching. */
  nearLabel: z.string().optional(),
  bbox: z.strictObject({ x: z.number(), y: z.number(), width: z.number(), height: z.number() }).optional(),
});

export const Mode = z.enum(["browser", "http"]);
export const Timeout = z.int().min(1).max(MAX_TIMEOUT_MS);

const AssertedEvent = z.strictObject({ type: z.literal("navigation"), url: z.string().optional(), title: z.string().optional() });

const base = {
  id: StepId,
  mode: Mode.optional(),
  timeout: Timeout.optional(),
  assertedEvents: z.array(AssertedEvent).optional(),
};
const target = { target: z.string().optional() };
const frame = { ...target, frame: z.array(z.int().min(0)).optional() };
const withSelectors = { ...frame, selectors: Selectors, fingerprint: Fingerprint.optional() };
const clickAttributes = {
  offsetX: z.number(),
  offsetY: z.number(),
  deviceType: z.enum(["mouse", "pen", "touch"]).optional(),
  button: z.enum(["primary", "auxiliary", "secondary", "back", "forward"]).optional(),
  duration: z.number().min(0).optional(),
};

// ── Chrome Recorder steps ────────────────────────────────────────────────────

export const ClickStep = z.strictObject({
  ...base,
  ...withSelectors,
  ...clickAttributes,
  type: z.literal("click"),
  /**
   * A click inside a pop-up the site shows only some of the time (a survey or notice): clicked if it appears within a
   * few seconds, skipped if not.
   */
  optional: z.boolean().optional(),
});
export const DoubleClickStep = z.strictObject({ ...base, ...withSelectors, ...clickAttributes, type: z.literal("doubleClick") });
export const HoverStep = z.strictObject({ ...base, ...withSelectors, type: z.literal("hover") });
export const ChangeStep = z.strictObject({ ...base, ...withSelectors, type: z.literal("change"), value: z.string() });
export const KeyDownStep = z.strictObject({ ...base, ...target, type: z.literal("keyDown"), key: z.string().min(1) });
export const KeyUpStep = z.strictObject({ ...base, ...target, type: z.literal("keyUp"), key: z.string().min(1) });
export const CloseStep = z.strictObject({ ...base, ...target, type: z.literal("close") });
export const SetViewportStep = z.strictObject({
  ...base,
  ...target,
  type: z.literal("setViewport"),
  width: z.number(),
  height: z.number(),
  deviceScaleFactor: z.number(),
  isMobile: z.boolean(),
  hasTouch: z.boolean(),
  isLandscape: z.boolean(),
});
export const EmulateNetworkConditionsStep = z.strictObject({
  ...base,
  ...target,
  type: z.literal("emulateNetworkConditions"),
  download: z.number(),
  upload: z.number(),
  latency: z.number(),
});
/** Page scroll when `selectors` is absent, element scroll when present. */
export const ScrollStep = z.strictObject({
  ...base,
  ...frame,
  type: z.literal("scroll"),
  x: z.number().optional(),
  y: z.number().optional(),
  selectors: Selectors.optional(),
  fingerprint: Fingerprint.optional(),
});
export const NavigateStep = z.strictObject({ ...base, ...target, type: z.literal("navigate"), url: z.string().min(1) });
export const WaitForElementStep = z.strictObject({
  ...base,
  ...withSelectors,
  type: z.literal("waitForElement"),
  operator: z.enum([">=", "==", "<="]).optional(),
  count: z.int().min(0).optional(),
  visible: z.boolean().optional(),
  properties: z.record(z.string(), z.unknown()).optional(),
  attributes: z.record(z.string(), z.string()).optional(),
});
export const WaitForExpressionStep = z.strictObject({ ...base, ...frame, type: z.literal("waitForExpression"), expression: z.string().min(1) });

// ── Extension steps ──────────────────────────────────────────────────────────

/**
 * A field key: snake_case (`custom` Workflows, and the filings root columns), or `extra_info.<snake_case_key>` (filings).
 * Which keys a Workflow may use depends on `target.schema` (checked in validate.ts). Expressed without refinements so it
 * survives JSON Schema export.
 */
export const FieldName = z
  .string()
  .regex(/^(extra_info\.)?[a-z][a-z0-9_]{0,63}$/, `must be a snake_case key (or ${EXTRA_INFO_PREFIX}<snake_case_key>)`);

export const Transform = z.enum(["trim", "number", "date", "absoluteUrl", "lowercase", "uppercase"]);

export const FieldExtraction = z.strictObject({
  field: FieldName,
  /** Omit to read the scope element itself. */
  selectors: Selectors.optional(),
  fingerprint: Fingerprint.optional(),
  /** Attribute to read (`href`, `datetime`, …); text content when omitted. */
  attribute: z.string().min(1).optional(),
  /** Regex applied to the raw value; the first capture group (or whole match) is kept. */
  regex: z.string().optional(),
  transforms: z.array(Transform).optional(),
});

export const ExtractStep = z.strictObject({
  ...base,
  type: z.literal("extract"),
  /** Name of an enclosing forEach `as` variable; the page when omitted. */
  scope: z.string().optional(),
  fields: z.array(FieldExtraction).min(1),
});

/** Downloads the URL held in `field` of the current Item; stores it content-addressed. */
export const DownloadStep = z.strictObject({
  ...base,
  type: z.literal("download"),
  field: FieldName,
  /** `attachment` files go to filing_files; `primary` fills the filing's own file columns. */
  role: z.enum(["primary", "attachment"]).optional(),
});

export const Pagination = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("page"), param: z.string().min(1), start: z.int().default(1), step: z.int().min(1).default(1) }),
  z.strictObject({ type: z.literal("offset"), param: z.string().min(1), limit: z.int().min(1), limitParam: z.string().optional() }),
  z.strictObject({ type: z.literal("cursor"), param: z.string().min(1), cursorPath: z.string().min(1) }),
]);

export const HttpRequestStep = z.strictObject({
  ...base,
  type: z.literal("httpRequest"),
  method: z.enum(["GET", "POST"]),
  url: z.string().min(1),
  headers: z.record(z.string(), z.string()).optional(),
  body: z.unknown().optional(),
  /** JSONPath to the array of items in the response. */
  itemsPath: z.string().min(1),
  /** field → JSONPath relative to an item. */
  mapping: z.record(z.string(), z.string().min(1)),
  pagination: Pagination.optional(),
  maxPages: z.int().min(1).optional(),
});

// Recursive steps: forEach/paginate contain steps, and the step union contains them. TypeScript cannot infer that
// cycle, so the recursive types are declared by hand (below) and the zod getters are annotated with them.
const ForEachBase = z.strictObject({
  ...base,
  type: z.literal("forEach"),
  itemSelectors: Selectors,
  fingerprint: Fingerprint.optional(),
  /** Variable name for the current item, used by `extract.scope` and templates. */
  as: z.string().regex(/^[a-z][a-zA-Z0-9_]*$/),
  maxItems: z.int().min(1).optional(),
});

const PaginateBase = z.strictObject({
  ...base,
  type: z.literal("paginate"),
  strategy: z.enum(["nextButton", "pageNumbers", "infiniteScroll", "loadMore"]),
  /** The next/load-more control or page-number links. Not needed for infiniteScroll. */
  selectors: Selectors.optional(),
  fingerprint: Fingerprint.optional(),
  maxPages: z.int().min(1).optional(),
});

type LeafStep =
  | z.infer<typeof ClickStep>
  | z.infer<typeof DoubleClickStep>
  | z.infer<typeof HoverStep>
  | z.infer<typeof ChangeStep>
  | z.infer<typeof KeyDownStep>
  | z.infer<typeof KeyUpStep>
  | z.infer<typeof CloseStep>
  | z.infer<typeof SetViewportStep>
  | z.infer<typeof EmulateNetworkConditionsStep>
  | z.infer<typeof ScrollStep>
  | z.infer<typeof NavigateStep>
  | z.infer<typeof WaitForElementStep>
  | z.infer<typeof WaitForExpressionStep>
  | z.infer<typeof ExtractStep>
  | z.infer<typeof DownloadStep>
  | z.infer<typeof HttpRequestStep>;

export interface ForEachStep extends z.infer<typeof ForEachBase> {
  steps: WorkflowStep[];
}
export interface PaginateStep extends z.infer<typeof PaginateBase> {
  steps: WorkflowStep[];
}
export type WorkflowStep = LeafStep | ForEachStep | PaginateStep;

const nestedSteps = (): z.ZodArray<z.ZodType<WorkflowStep>> => z.array(WorkflowStep).min(1);

export const ForEachStep = ForEachBase.extend({
  get steps(): z.ZodArray<z.ZodType<WorkflowStep>> {
    return nestedSteps();
  },
});

export const PaginateStep = PaginateBase.extend({
  get steps(): z.ZodArray<z.ZodType<WorkflowStep>> {
    return nestedSteps();
  },
});

export const WorkflowStep: z.ZodType<WorkflowStep> = z.discriminatedUnion("type", [
  ClickStep,
  DoubleClickStep,
  HoverStep,
  ChangeStep,
  KeyDownStep,
  KeyUpStep,
  CloseStep,
  SetViewportStep,
  EmulateNetworkConditionsStep,
  ScrollStep,
  NavigateStep,
  WaitForElementStep,
  WaitForExpressionStep,
  ExtractStep,
  DownloadStep,
  HttpRequestStep,
  ForEachStep,
  PaginateStep,
]);

// ── Workflow document ────────────────────────────────────────────────────────────

export const TargetField = z.strictObject({
  name: FieldName,
  type: z.enum(["string", "date", "number", "url"]),
  required: z.boolean().default(false),
  /** Values must match this regex (validation, not extraction). */
  pattern: z.string().optional(),
});

/** An HTTP header name (RFC 9110 token). */
export const HeaderName = z.string().regex(/^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$/, "a header name is letters, digits and - only");
const HeaderValue = z.string().max(1000).regex(/^[^\r\n]*$/, "a header value is one line");

/**
 * How the crawler identifies itself to the site, on every request of every Replay (Recording, Unattended test, scheduled Replay).
 * Some sites ask automated tools to declare a User-Agent with contact details (e.g. SEC's fair-access policy).
 */
export const RequestIdentity = z.strictObject({
  userAgent: HeaderValue.min(1).max(300).optional(),
  /** Extra headers, e.g. From or Accept-Language. No credentials or cookies (see FORBIDDEN_REQUEST_HEADERS). */
  headers: z.record(HeaderName, HeaderValue).optional(),
});

export const Strategy = z.strictObject({
  id: StepId,
  /** `api`: httpRequest/download only. `ui`: page-driven, browser or http mode per step. */
  kind: z.enum(["api", "ui"]),
  steps: z.array(WorkflowStep).min(1),
});

export const Workflow = z.strictObject({
  flowFormat: z.literal(WORKFLOW_FORMAT),
  flowId: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/, "flowId is a lowercase slug"),
  version: z.int().min(1),
  title: z.string().min(1),
  source: z.strictObject({
    /** ISO 3166-1 alpha-2. */
    country: z.string().regex(/^[A-Z]{2}$/, "country is an ISO 3166-1 alpha-2 code"),
    name: z.string().min(1),
    url: z.url(),
  }),
  target: z.strictObject({
    /** `custom`: user-named keys. `filings`: the filings vocabulary, document_url required (ADR 0002). */
    schema: z.enum(FIELD_SCHEMAS).default("filings"),
    fields: z.array(TargetField).min(1),
    /**
     * Field whose value identifies an Item across Replays (filings: becomes filing_id when filing_id is not extracted).
     * Required for `filings`; in `custom` Workflows, omit it to identify an Item by a hash of all its values.
     */
    dedupeKey: FieldName.optional(),
    /** Lists are newest-first, so incremental Replays may stop at the first already-seen item. */
    newestFirst: z.boolean().default(false),
  }),
  /** Fixed values applied to every Item (e.g. filing_type when a page lists one type only). */
  constants: z.record(z.string(), z.string()).optional(),
  timeout: Timeout.optional(),
  request: RequestIdentity.optional(),
  selectorAttribute: z.string().optional(),
  /** Tried in order; the first strategy whose output validates wins. */
  strategies: z.array(Strategy).min(1),
});

export type Selectors = z.infer<typeof Selectors>;
export type Fingerprint = z.infer<typeof Fingerprint>;
export type FieldExtraction = z.infer<typeof FieldExtraction>;
export type HttpRequestStep = z.infer<typeof HttpRequestStep>;
export type ExtractStep = z.infer<typeof ExtractStep>;
export type DownloadStep = z.infer<typeof DownloadStep>;
export type Strategy = z.infer<typeof Strategy>;
export type Workflow = z.infer<typeof Workflow>;
export type RequestIdentity = z.infer<typeof RequestIdentity>;
export type StepType = WorkflowStep["type"];
