# Implementation plan

See [design.md](design.md) for the agreed design. Each phase has an exit criterion, and nothing moves on until it is met.

## Repository layout (npm workspaces, TypeScript 6.0, Node 22+)

```
packages/
  dsl/        Flow schema (Zod → JSON Schema), types, Recorder-format adapter, JSON Patch helpers
  storage/    SQLite (better-sqlite3) migrations, filings repo, content-addressed file store interface
  executor/   Interpreter, step handlers, locator resolver + fingerprint scorer, Crawlee wiring
  validate/   Schema/golden validation, volume anomaly, canary
  recorder/   Playwright launcher, trace/HAR capture, annotation overlay, bundle writer
  compiler/   Bundle → UI flow (LLM), list generalization, HAR → API flow
  healer/     Tier-1 healing, LLM repair (context bundle → JSON Patch), sandbox replay, promotion policy
  llm/        Claude client, model routing (Haiku/Sonnet/Opus), prompt caching, token budgets, DOM trimmer
  cli/        record | compile | run | heal | diff | approve | rollback | schedule
flows/        Versioned flow JSON + recording bundles + golden values (git-tracked)
fixtures/     Small static pages for unit/mutation tests
```

Tooling: npm workspaces (pnpm/corepack not available on Node 26), TypeScript 6.0 strict (7.0 not yet supported by typescript-eslint), Vitest, ESLint, tsx. Dependencies are MIT, Apache or BSD only. A license check runs in CI.

## Phase 0: Scaffold (½ day)
- Workspace, tsconfig, Vitest, ESLint, CI (lint, typecheck, test, license check), Dockerfile based on the Playwright base image.
- **Exit:** `npm run check` passes. ✅ Done 2026-12-07; Docker image verified 2026-12-08 (checks + headless Chromium pass in container).

## Phase 1: Spike: Recorder-format superset (1–2 days)
- Record sample flows in Chrome DevTools Recorder and parse them with `@puppeteer/replay`.
- Prototype the added step types (`forEach`, `paginate`, `extract`, `download`, `httpRequest`) and `fingerprint` and `mode`
  fields, either as `customStep` or as extended step types. Check that the parser and stringify extensions tolerate them.
- **Exit:** a written decision (in `docs/adr/0001-flow-format.md`) on how the superset is represented. If `@puppeteer/replay`
  fights us, fall back to our own parser that stays format-compatible with Recorder steps. ✅ Done: see ADR 0001 (own parser + replay adapter).

## Phase 2: DSL package (2 days)
- Zod schemas for all step types, selectors, fingerprints, flow metadata (id, version, country, source, field mapping, dedupe key).
- JSON Schema export, validator, and JSON Patch apply/diff utilities.
- **Exit:** round-trip tests: Recorder JSON → our flow → Recorder JSON for the base step types, and invalid flows are rejected.
  ✅ Done 2026-12-08: `packages/dsl` (schema, semantic validator, JSON Schema in `schema/flow.schema.json`, JSON Patch
  helpers with locator/structural classification, DevTools converter). 31 dsl tests. See ADR 0001 implementation notes.

## Phase 3: Storage (1–2 days)
- Migrations for `filings` (the root columns plus `extra_info` JSON), `filing_files`, `runs`, `flow_versions`, `heal_events`,
  `token_usage`.
- `FileStore` interface plus a local content-addressed implementation.
- **Exit:** upsert-by-dedupe-key and attachment tests pass.

## Phase 4: Executor core (4–5 days). This is the deterministic heart.
- Interpreter: walks the flow and dispatches to step handlers, with run context and variables (`{item.x}` style).
- Handlers: navigate, waitForElement, click, change, scroll, `forEach`, `paginate` (next button, page numbers, infinite scroll,
  load more), `extract`, `download`, `httpRequest` (with JSONPath mapping and pagination params).
- Mode switching: Cheerio/`HttpCrawler` for `http` steps, `PlaywrightCrawler` for `browser` steps, browser launched lazily.
- Locator resolver: tries candidates in order, then the fingerprint scorer, emitting soft-heal events.
- Incremental logic (seen keys, early stop), `--full`, polite rate limits.
- API flow first, then UI flow as the fallback.
- **Exit:** every handler has a fixture-page test, and a hand-written flow runs end-to-end on a local fixture site with zero network
  calls.

## Phase 5: Validation and failure detection (1–2 days)
- Schema, golden and MIME validation, rolling-average volume check, canary re-extraction.
- Failure classification: hard, validation, volume or canary, with an "immediate" vs "only if it persists" policy.
- **Exit:** each signal is triggered by a crafted fixture.

## Phase 6: Recorder (4–5 days)
- `record <url>` launches Chrome with trace and HAR.
- Captures actions in Recorder format, with multi-candidate selectors and fingerprints per action.
- Injected overlay modes: mark field (→ root column or `extra_info`), mark 2 list items, mark next-page control, pick the dedupe key.
- Writes the bundle: actions, trimmed DOM per step, screenshots, HAR, annotations, golden values.
- **Exit:** recording a fixture site produces a complete bundle that is checked against a schema.

## Phase 7: LLM layer and compiler (4–5 days)
- `llm` package: Claude client, model routing, prompt caching, per-flow token and attempt budgets, usage logging, DOM trimmer.
- Deterministic list generalization from the 2 marked items, with an LLM fallback.
- Bundle → UI flow via Sonnet 5.5 with structured output, validated by the DSL schema, retried on validation errors.
- HAR → API flow: find the responses that contain golden values, derive the request template, pagination and JSONPath mapping.
- **Exit:** compiling the recorded fixture bundles produces flows that run deterministically and match the golden values.

## Phase 8: Healer (4–5 days)
- Context bundle builder: failing step, original and current DOM and screenshots, schema and golden values, error, fresh HAR.
- Repair calls that output JSON Patch, with an optional Playwright MCP session for inspecting the live page.
- Sandbox replay plus validation. Promotion policy: locator-only patches auto-promote, structural patches wait for approval.
  Escalation from Sonnet to Opus after 2 failures.
- DOM-mutation test suite: tier 1 must handle cosmetic changes with zero LLM calls, and tier 2 must be triggered only when it should be.
- **Exit:** mutation suite passes, and the LLM call count is asserted for each mutation.

## Phase 9: Versioning and operations (2–3 days)
- Immutable flow versions in `flows/<flow-id>/v<N>/`, with git commits on promotion.
- CLI `diff`, `approve`, `rollback`, plus `schedule` (per-flow cron via node-cron).
- Webhook notifier (Slack, Teams or email) for heal events, approval requests and hard failures.
- **Exit:** a full lifecycle on a fixture: record → compile → run → mutate site → heal → approve → rollback.

## Phase 10: Pilot (1–2 weeks)
- Three real public sites, one of each type: JSON API, server-rendered HTML with pagination, and JS-heavy with tiles and lists. Candidates are
  proposed at the start of this phase and checked against each site's terms and robots.txt.
- Run them on a schedule for 2+ weeks, then measure success rate, soft heals, LLM heals, tokens per run, and false alarms.
- **Exit:** pilot report, plus a backlog for v2 (dashboard, login, S3, distributed workers).

## Critical path and parallelism
`0 → 1 → 2 → 4 → 7 → 8 → 9 → 10`
- Phase 3 (storage) and Phase 5 (validation) can run in parallel with Phase 4 once Phase 2 lands.
- Phase 6 (recorder) can run in parallel with Phase 4 once Phase 2 lands.

## Rough total
About 6–7 weeks of engineering for one developer before the pilot, then 1–2 weeks of pilot.
