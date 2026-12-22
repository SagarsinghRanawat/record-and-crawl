# Design: Record-once, deterministic filings crawler with LLM self-healing

Status: agreed (grilling session, 2026-12-07)

## Principle

The LLM runs only at **compile time** (turning a recording into a flow) and at **failover** (repairing a broken flow).
Every normal run is a deterministic interpreter executing a JSON flow with zero LLM calls.

## Problem being replaced

Business teams describe where filings live on market/exchange websites ("open page, wait for tile, click, wait for list,
iterate, get metadata and files"). Developers hand-write Playwright scripts, check the network tab for JSON APIs to skip the
UI, and fix scripts by hand whenever the site changes.

## Components

```
record ──► Recording bundle ──► compile (LLM) ──► Flow JSON (UI flow + optional API flow)
                                                        │
                                       run (deterministic executor, Crawlee + Playwright + Cheerio)
                                                        │
                                             validate (schema, golden, volume, canary)
                                               ok │            │ fail
                                                  ▼            ▼
                                               storage      heal: non-LLM locator healing
                                                                  └─► LLM repair (JSON Patch)
                                                                        └─► sandbox replay + validate
                                                                              └─► auto-promote / approval
```

### 1. Recorder (`record <url>`)
- Launches a Playwright-controlled Chrome with trace and `recordHar` enabled and an injected annotation overlay.
- User clicks through the flow, then annotates:
  - target fields, which become the schema plus golden values: user-named keys (`custom` schema), or the filings
    root columns and `extra_info` (`filings` preset); see [ADR 0002](adr/0002-custom-field-keys.md)
  - two repeating list items (to generalize the loop); without them the page gives one record
  - the next-page control, if present (next button / page numbers / infinite scroll / load more)
  - the dedupe key (filings default: document URL; custom default: a hash of all values)
- Output: **recording bundle** = actions (Recorder-format steps), per-step trimmed DOM snapshot, screenshots, HAR,
  annotations, golden values.
- Users are business users; developers step in only when self-healing can't fix a flow.

### 2. Flow DSL
- **Superset of the Chrome DevTools Recorder JSON format**. It keeps its step types and `selectors: string[][]` multi-candidate
  arrays (css, aria/, text/, xpath/, pierce/).
- Added step types: `forEach`, `paginate`, `extract`, `download`, `httpRequest`.
- Added per-element `fingerprint` (tag, text, key attributes, position, nearby stable label).
- Added per-step `mode`: `browser` | `http`.
- Added flow-level `request`: a `userAgent` and extra `headers` sent on every request of every run (recording, check,
  replay, schedule), for sites that ask automated tools to identify themselves. Flows are shared configuration, so the
  validator refuses credentials, cookies and browser-owned headers (Authorization, Cookie, Host, …).
- Versioned, validated against a JSON Schema before every run. The LLM can only emit or patch this JSON, never code.
- Compatibility with `@puppeteer/replay` is confirmed in an early spike.

### 3. Compiler (`compile`)
- Sonnet 5.5 turns the recording bundle into a **UI flow**.
- List generalization is deterministic first: the common selector is computed from the two marked items. The LLM is used only if that fails.
- **API detection**: search the HAR for responses that contain golden values. If found, derive an `httpRequest` **API flow**
  (endpoint, method, params, pagination params, JSONPath field mapping). The API flow runs first and the UI flow is the fallback.

### 4. Executor (`run`)
- Fixed TypeScript interpreter on **Crawlee** (queues, retries, concurrency, rate limiting), **Playwright** for `browser`
  steps, **Cheerio** for `http` steps. The browser is launched only when a step needs it.
- Locator resolution: try candidates in order, then score each match against the fingerprint. A match on a non-primary candidate
  above the threshold counts as a **soft heal**, which is logged and needs no LLM.
- Incremental by default: skip already-seen dedupe keys, and stop pagination early on newest-first lists. `--full` refreshes everything.
- Polite rate limiting on by default.

### 5. Failure detection
| Signal | Trigger |
|---|---|
| Hard failure: all locator candidates fail, HTTP error, or the API response shape changed | heal immediately |
| Validation failure: required null, type/regex mismatch, wrong MIME type | heal immediately |
| Volume anomaly: zero or far below the rolling average | heal only if it persists |
| Canary: re-extract one known historical filing and compare with golden values | heal only if it persists |

### 6. Healer (`heal`)
- Tier 1, no LLM: fallback locator candidates plus fingerprint scoring (Healenium-style idea).
- Tier 2, LLM: a context bundle made of
  - the flow, with the failing step highlighted
  - the original recording's trimmed DOM and screenshot for that step
  - the current trimmed DOM and screenshot
  - the schema and golden values
  - the error and validation report
  - a fresh HAR
- The LLM may inspect the live page via Playwright MCP. Its output is an **RFC 6902 JSON Patch** only.
- Every patch is replayed in a sandbox and validated before promotion.
- Promotion policy: **locator-only patches auto-promote** with a notification. **Structural patches** (steps added or removed,
  API↔UI mode switch) wait for human approval of the diff.

### 7. LLM usage and cost
- Sonnet 5.5 is the default model for compile and repair. Haiku 5.5 handles cheap tasks (field mapping, failure classification).
  Opus 5.5 is used only after two failed Sonnet repairs.
- Trimmed DOMs, prompt caching for the DSL spec and schema, a maximum number of repair attempts per flow per day, a token budget per flow,
  and token use logged per run.

### 8. Storage
- `custom` flows (ADR 0002): records are stored as JSON per flow, with the lineage and source columns below and a
  `record_key` (dedupe key value, or a hash of all values). The `filings` table is for `filings` flows.
- SQLite `filings` table, with root columns:
  - Source: `country`, `source_name`, `source_url`
  - Company: `company_name`, `company_identifier`, `identifier_type`
  - Filing: `filing_id`, `filing_type`, `title`, `filing_date`, `period_end`, `language`
  - Document: `document_url`, `file_hash`, `file_path`, `mime_type`
  - Lineage: `flow_id`, `flow_version`, `run_id`, `fetched_at`
  - Everything else: `extra_info` (JSON)
- Required: `country`, `source_name`, `filing_id`, `document_url`. Other root fields are nullable.
- Child table `filing_files` holds multiple attachments per filing.
- Files are stored content-addressed (SHA-256) behind a storage interface, so S3 or Blob storage can be added later.

### 9. Versioning
- Flow versions are immutable, stored in git with their recording bundle and golden values.
- Each run records `flow_version`. `rollback` re-pins an earlier version.

### 10. Operations
- CLI: `record`, `compile`, `run`, `heal`, `diff`, `approve`, `rollback`.
- Per-flow cron scheduling.
- Webhook notifications (Slack, Teams or email) for heal events, approval requests and hard failures.
- Development happens locally. It runs directly on Linux, Windows or macOS with Node and the installed Chrome or Edge, on a server too: no Docker image (dropped 2026-12-22). A web dashboard is deferred to v2.

### 11. Testing
- Recording bundles double as offline CI fixtures: saved HTML and HAR, no network.
- Unit tests for each DSL step type against small fixture pages.
- DOM-mutation suite (renamed classes, wrapped divs, moved elements) to check that tier-1 healing recovers and that the LLM is triggered
  only when it should be.

### 12. Scope and constraints
- In scope: public pages only.
- Out of scope for now: login and CAPTCHAs. Revisit later.
- No AGPL dependencies. Ideas are borrowed from workflow-use, Skyvern and Integuru, not their code.
- No commercial (Kadoa) evaluation.
- Pilot: three sites, one with a JSON API, one server-rendered HTML site with pagination, and one JS-heavy site with tiles and dynamic lists.

## Prior art (Dec 2026 research)
| Tool | Use |
|---|---|
| Crawlee, Playwright, Cheerio | Adopt as the executor runtime |
| Chrome DevTools Recorder format + `@puppeteer/replay` | Adopt as the base of the DSL (superset) |
| Playwright trace / `recordHar` | Adopt for recording capture |
| Playwright MCP / Stagehand (MIT) | Repair-time tooling only |
| Zod / JSON Schema | Schema and golden-value validation |
| workflow-use, Skyvern, Integuru (AGPL) | Ideas only |
| Healenium (Java) | Fingerprint-healing idea only |
