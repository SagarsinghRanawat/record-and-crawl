# Implementation plan

See [design.md](design.md) for the agreed design. Each phase has an exit criterion, and nothing moves on until it is met.

**Rename status:** [GLOSSARY.md](../GLOSSARY.md) sets the project's words (Workflow, Recording, Replay, Item). Stages 1 and 2
have landed: the code uses the glossary names and the old exported names are gone. Only the on-disk names (stage 3) remain:
the `webcrawler.flow/v1` and `webcrawler.bundle/v1` tags, the `flowFormat`/`flowId` keys, file names, and the Item columns
`flow_id`, `flow_version`, `run_id`, `record_key`.

## Repository layout (npm workspaces, TypeScript 6.0, Node 22+)

```
packages/
  dsl/        Flow schema (Zod → JSON Schema), types, Recorder-format adapter, JSON Patch helpers
  recorder/   Playwright launcher, action capture, trace/HAR, annotation overlay, recording bundle writer
  compiler/   Bundle → flow: rule-based draft (Phase 3), LLM steps and HAR → API flow (Phase 7)
  executor/   Interpreter, step handlers, locator resolver + fingerprint scorer, Crawlee wiring (starts as the Phase 3 replay)
  storage/    SQLite (better-sqlite3) migrations, filings repo, content-addressed file store interface
  validate/   Schema/golden validation, volume anomaly, canary
  healer/     Tier-1 healing, LLM repair (context bundle → JSON Patch), sandbox replay, promotion policy
  llm/        Claude client, model routing (Haiku/Sonnet/Opus), prompt caching, token budgets, DOM trimmer
  cli/        record | compile | run | heal | diff | approve | rollback | schedule
flows/        Versioned flow JSON + recording bundles + golden values (git-tracked)
fixtures/     Local fixture site + small static pages for unit/mutation tests
```

Tooling: npm workspaces (pnpm/corepack not available on Node 26), TypeScript 6.0 strict (7.0 not yet supported by typescript-eslint), Vitest, ESLint, tsx. Dependencies are MIT, Apache or BSD only. A license check runs in CI.

> **Reordered 2026-12-08.** The recorder now comes before the full executor, built together with a rule-based draft compiler
> and a minimal replay, so every recording is checked by replaying it straight away. Storage moved after the executor because
> nothing before it needs it. Old phase numbers: storage was 3, executor 4, validation 5, recorder 6.

## Phase 0: Scaffold (½ day)
- Workspace, tsconfig, Vitest, ESLint, CI (lint, typecheck, test, license check), Dockerfile based on the Playwright base image.
- **Exit:** `npm run check` passes. ✅ Done 2026-12-07; Docker image verified 2026-12-08 (checks + headless Chromium pass in container). Docker was dropped 2026-12-22: CI runs the checks on Linux, Windows and macOS instead.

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

## Phase 3: Recorder + draft compile + minimal replay (6–8 days). First end-to-end loop: record a site, see data come out.
- **Fixture site** (`fixtures/site`): a small local web server that copies the target pattern: markets page → "Company filings"
  tile → list of filings (2+ pages) with PDF links, plus a JSON API that serves the same data. Used by every automated test from
  here on.
- **Recorder** (`packages/recorder`, `record <url>`):
  - Opens a headed Chromium via Playwright, with tracing and `recordHar` turned on.
  - An injected script captures navigate, click, change and key actions in Recorder step format.
  - Each action gets several locator candidates (`aria/` role+name, `text/`, `selectorAttribute` (for example `data-testid`),
    CSS, XPath) and a fingerprint (tag, text, key attributes, bounding box, nearby label).
  - A trimmed DOM snapshot and a screenshot are saved per step.
- **Annotation overlay:**
  - mark field → pick a root column or `extra_info.<key>`;
  - mark 2 list items;
  - mark the next-page control;
  - choose the dedupe key.
  - Values marked on the page become the golden values.
- **Recording bundle:** a folder with `bundle.json` (zod-validated: actions, annotations, golden values, metadata), `snapshots/`,
  `screenshots/` and `network.har`.
- **Rule-based draft compile** (`packages/compiler`, `compile --draft`, no LLM):
  - recorded actions → standard steps;
  - the 2 marked items → common item selector → `forEach`;
  - marked fields → `extract` with selectors relative to the item;
  - next-page control → `paginate`;
  - annotations → `target`.
  - The draft must pass `validateFlow`.
- **Minimal replay** (`packages/executor`, `replay`): Playwright browser mode only.
  - Handlers: navigate, waitForElement, click, change, `forEach`, `extract`, `paginate` (nextButton).
  - Locator candidates are tried in order; there's no fingerprint scoring yet.
  - Prints the extracted records and compares them with the golden values.
- **Exit:**
  - On the fixture site, a scripted recording (Playwright standing in for the user) → draft flow → replay gives records equal to
    the golden values, in a test.
  - One manual recording of a real public page replays successfully.
- **Status 2026-12-08:** built and tested on the fixture site (70 tests pass locally and in Docker). The record → compile → replay
  test extracts all 25 filings across 3 pages, and both recorded examples match. **Still open:** the manual recording of a real
  public page (needs a person at the browser).
  - Choices made while building:
    - Browsers: bundled Chromium, else installed Chrome, else Edge (`WEBCRAWLER_BROWSER_CHANNEL` overrides).
    - Every recorded click/change is preceded by a `waitForElement` on the same selectors.
    - Actions recorded after annotation starts are dropped, with a warning.
    - Downloads and `httpRequest` are reported as skipped until Phase 4.
  - **First real-site recording (Companies House filing history), 2026-12-08:** it showed 4 items instead of 25 and broken PDF
    links. Fixed in the recorder:
    - table cells are lifted to their row;
    - two marks in one row use that row and the next one;
    - header rows are excluded (`tr:has(> td)`);
    - a URL field marked on a cell uses the link's `href`;
    - a page number is refused as the next-page control;
    - the dedupe default follows the best marked field until the user picks one;
    - stray clicks on non-interactive elements are flagged and dropped by the compiler.
    
    A registry-style fixture page (`/registry/...`) and two regression tests reproduce that session. 78 tests pass. Re-recording the real site is still open.
  - **Custom field keys, 2026-12-08** ([ADR 0002](adr/0002-custom-field-keys.md)): users name each value while marking
    (a key is suggested); the filings fields are an optional preset (tutorial, Companies House). File links and the
    dedupe key are optional; without a dedupe key a record is identified by a hash of its values. The local web app
    (`npm start`, `packages/web`) starts recordings, the tutorial and replays from a home page. (2026-12-21: recording and the
    tutorial were taken out of it; it lists Recordings, shows their Items and replays them.)
  - **Recorder tutorial and recording feedback, 2026-12-08** (added before the re-recording, because the first session showed
    the toolbar alone doesn't explain what to mark):
    - `webcrawler tutorial` starts the fixture site and runs the real recorder with a coach panel: 3 lessons
      (cards with a walk from the markets tile, the registry table, and a new one-page `/notices` list with no Next).
    - Every mark is checked against an answer key built from the fixture data. Wrong marks are refused with an
      explanation (blocking): two values in one row, wrong field name, `href` used for a title, part of a cell, a page
      number or another element as "next", marks out of order. Record-mode clicks and stray clicks are explained.
    - Each lesson ends with a draft compile and full replay, a table of the first records and a short recap.
    - For every recording, not only the tutorial: once the list is marked, every entry it matches gets a dashed outline
      (the two marked ones are numbered), saved fields show their row 1 and row 2 values (with a warning when row 2 has
      none), and `record` ends with a quick check (draft compile + headless replay of about two pages, golden comparison).
      `--skip-check` turns that off.
    - 83 tests pass.

## Phase 4: Executor (4–5 days). The deterministic heart, grown from the Phase 3 replay.
- Crawlee wiring: `PlaywrightCrawler` for `browser` steps and Cheerio/`HttpCrawler` for `http` steps, with the browser launched lazily.
- Remaining handlers: hover, scroll, keys, all `paginate` strategies (page numbers, infinite scroll, load more), `download`,
  and `httpRequest` (JSONPath mapping, page/offset/cursor pagination).
- Locator resolver: candidates in order, then the fingerprint scorer, emitting soft-heal events.
- Incremental logic (seen keys, early stop), `--full`, polite rate limits. Strategies are tried in order (API first, UI as the fallback).
- **Exit:**
  - every handler has a test against the fixture site;
  - the Phase 3 recorded bundles replay with zero network calls beyond the local fixture site;
  - a hand-written API-strategy flow runs against the fixture site's JSON API.

## Phase 5: Storage (1–2 days)
- Migrations for `filings` (the root columns plus `extra_info` JSON), `filing_files`, `runs`, `flow_versions`, `heal_events`,
  `token_usage`.
- `FileStore` interface plus a local content-addressed implementation. The executor writes records and files through it.
- **Exit:** upsert-by-dedupe-key and attachment tests pass, and a fixture-site run stores filings and PDFs.

## Phase 6: Validation and failure detection (1–2 days)
- Schema, golden and MIME validation, rolling-average volume check, canary re-extraction.
- Failure classification: hard, validation, volume or canary, with an "immediate" vs "only if it persists" policy.
- **Exit:** each signal is triggered by a crafted fixture.

## Phase 7: LLM layer and compiler (4–5 days)
- `llm` package: Claude client, model routing, prompt caching, per-flow token and attempt budgets, usage logging, DOM trimmer.
- LLM steps on top of the rule-based draft: a fallback when list generalization fails, cleanup (redundant waits, step names),
  and better locator candidates. The output is validated by the DSL schema and retried on validation errors.
- HAR → API flow: find the responses that contain golden values, derive the request template, pagination and JSONPath mapping,
  and add it as an `api` strategy ahead of `ui`.
- **Exit:** compiling the recorded fixture bundles produces flows that run deterministically and match the golden values, and the
  fixture site's JSON API is detected and used.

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
`0 → 1 → 2 → 3 → 4 → 7 → 8 → 9 → 10`
- Phase 5 (storage) needs only Phase 2, so it can run any time alongside 3 or 4. The executor writes to it from Phase 5 onwards.
- Phase 6 (validation) can run alongside Phase 4 once Phase 3 has produced golden values.

## Rough total
About 7 weeks of engineering for one developer before the pilot, then 1–2 weeks of pilot. That's a few days more than
before, for the fixture site and for the minimal replay that later grows into the executor.
