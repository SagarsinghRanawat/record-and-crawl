/** Version tag of the canonical flow document. Bump on breaking changes to the schema. */
export const FLOW_FORMAT = "webcrawler.flow/v1" as const;

/** Longest step or flow timeout the DSL accepts (ms). Chrome Recorder caps at 30 s; we allow slow filing sites more. */
export const MAX_TIMEOUT_MS = 600_000;
/** Chrome Recorder / @puppeteer/replay upper bound; export clamps to this. */
export const RECORDER_MAX_TIMEOUT_MS = 30_000;

/**
 * Root columns of the `filings` table (design §8) that a flow can fill from page or API data.
 * country/source_name/source_url come from `flow.source`; file_hash/file_path/mime_type from `download`;
 * flow_id/flow_version/run_id/fetched_at from the runtime. Anything else goes to `extra_info.<key>`.
 */
export const EXTRACTABLE_ROOT_FIELDS = [
  "company_name",
  "company_identifier",
  "identifier_type",
  "filing_id",
  "filing_type",
  "title",
  "filing_date",
  "period_end",
  "language",
  "document_url",
] as const;
export type ExtractableRootField = (typeof EXTRACTABLE_ROOT_FIELDS)[number];

export const EXTRA_INFO_PREFIX = "extra_info.";

/** Root fields every flow must produce, beyond those taken from `flow.source`. */
export const REQUIRED_TARGET_FIELDS = ["document_url"] as const;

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
