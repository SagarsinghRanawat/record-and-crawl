/** Version tag of the canonical Workflow document. Bump on breaking changes to the schema. */
export const WORKFLOW_FORMAT = "webcrawler.flow/v1" as const;

/** Longest step or Workflow timeout the DSL accepts (ms). Chrome Recorder caps at 30 s; we allow slow filing sites more. */
export const MAX_TIMEOUT_MS = 600_000;
/** Chrome Recorder / @puppeteer/replay upper bound; export clamps to this. */
export const RECORDER_MAX_TIMEOUT_MS = 30_000;

/**
 * Root columns of the `filings` table (design §8) that a Workflow can fill from page or API data.
 * country/source_name/source_url come from `workflow.source`; file_hash/file_path/mime_type from `download`;
 * flow_id/flow_version/run_id/fetched_at from the runtime. Anything else goes to `extra_info.<key>`.
 * In the order the recorder's toolbar offers them.
 */
export const EXTRACTABLE_ROOT_FIELDS = [
  "filing_id",
  "title",
  "document_url",
  "filing_date",
  "filing_type",
  "company_name",
  "company_identifier",
  "identifier_type",
  "period_end",
  "language",
] as const;
export type ExtractableRootField = (typeof EXTRACTABLE_ROOT_FIELDS)[number];

export const EXTRA_INFO_PREFIX = "extra_info.";

/** Field schemas a Workflow can use (ADR 0002): user-named keys, or the filings vocabulary above. */
export const FIELD_SCHEMAS = ["custom", "filings"] as const;
export type FieldSchema = (typeof FIELD_SCHEMAS)[number];

/** A user-named key in a `custom` Workflow. */
export const CUSTOM_KEY_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;

/** Columns the runtime adds to every Item, so a `custom` Workflow may not use them as keys. */
export const RESERVED_FIELD_NAMES = [
  "country",
  "source_name",
  "source_url",
  "flow_id",
  "flow_version",
  "run_id",
  "fetched_at",
  "file_hash",
  "file_path",
  "mime_type",
  "record_key",
] as const;

/** Root fields every `filings` Workflow must produce, beyond those taken from `workflow.source`. */
export const REQUIRED_TARGET_FIELDS = ["document_url"] as const;

/** The dedupe key a `filings` Workflow gets when the person picks none: the first of these it has. */
export const DEFAULT_DEDUPE_KEYS = ["filing_id", "document_url"] as const;

/**
 * Step types that need a real browser (Playwright). They may not use `mode: "http"`.
 * navigate/waitForElement/forEach/extract/paginate(nextButton|pageNumbers) also run in http mode via Cheerio.
 */
export const BROWSER_ONLY_STEP_TYPES = [
  "click",
  "doubleClick",
  "hover",
  "change",
  "keyDown",
  "keyUp",
  "close",
  "setViewport",
  "scroll",
  "emulateNetworkConditions",
  "waitForExpression",
] as const;

/** Paginate strategies that need a browser. */
export const BROWSER_ONLY_PAGINATION = ["infiniteScroll", "loadMore"] as const;

/** Step types allowed in an `api` strategy (no DOM at all). */
export const API_STRATEGY_STEP_TYPES = ["httpRequest", "download"] as const;

/**
 * Request headers a Workflow may not set (`workflow.request.headers`). Workflows are shared configuration, so they must not
 * carry credentials or session cookies; Host and Content-Length belong to the browser; the User-Agent has its own
 * key (`workflow.request.userAgent`).
 */
export const FORBIDDEN_REQUEST_HEADERS = ["authorization", "proxy-authorization", "cookie", "host", "content-length", "user-agent"] as const;
