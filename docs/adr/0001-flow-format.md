# ADR 0001: Flow format as a superset of the Chrome DevTools Recorder format

- Status: accepted (Option A, own format + converter, chosen by project owner 2026-12-07)
- Date: 2026-12-07
- Spike: [spikes/recorder-format](../../spikes/recorder-format) (tests pin every fact below)

## Context

The design (Q19) asks for a flow DSL that extends the Chrome DevTools Recorder JSON format. That format already has the
multi-candidate `selectors: string[][]` (css, `aria/`, `text/`, `xpath/`, `pierce/`) we need for non-LLM healing. We need to
add `forEach`, `paginate`, `extract`, `download` and `httpRequest` step types, plus per-step `fingerprint`, `mode` and `id`.
The question is how much of `@puppeteer/replay` (v4.0.2, Apache-2.0) we can use as the parser and runtime.

## What the spike found (`@puppeteer/replay` 4.0.2)

| Behaviour | Result | Test |
|---|---|---|
| Plain DevTools recordings parse, and multi-candidate selectors are preserved | ✅ | `replay-behaviour.test.ts` |
| Unknown fields on standard steps (`fingerprint`, `mode`) | ❌ silently **dropped** | same file |
| Unknown step types (`forEach`, …) | ❌ **rejected** ("not supported") | same file |
| Arbitrary nested data in `customStep.parameters` | ✅ kept verbatim | same file |
| `selectors` on a `customStep` | ❌ dropped, so they must live inside `parameters` | same file |
| Unknown top-level fields (`flowId`, `version`) | ❌ dropped | same file |
| Step `timeout` above 30 000 ms | ❌ rejected | same file |
| JSON stringify of flows containing customSteps | ✅ (appends a `//# recorderSourceMap=` line, removed with `stripSourceMap`) | same file |
| `createRunner` + a custom `RunnerExtension` sees every step, customSteps included, without Puppeteer installed | ✅ | same file |

## Decision

1. **The canonical flow is our own document, and we parse it ourselves.**
   - Standard steps keep the exact Recorder shapes (`type` names, `selectors`, `assertedEvents`, `offsetX/Y`, …), plus the optional
     `fingerprint`, `mode` and `id`.
   - Extension steps are new top-level `type`s with nested `steps`.
   - Flow metadata (`flowFormat: "webcrawler.flow/v0"`, `flowId`, `version`) sits at the top level.
   - Phase 2 writes Zod schemas for this. The Recorder step shapes are mirrored from `@puppeteer/replay`'s `Schema` types.
   - `@puppeteer/replay` is **not** the parser for canonical flows, because it would strip or reject the extensions and cap timeouts.

2. **`@puppeteer/replay` is used only in an adapter at the edge** (`importFromRecorder` / `exportToRecorder`):
   - **Import:** plain DevTools Recorder exports → flow. Users can record in stock Chrome as a fallback to our recorder.
   - **Export:** flow → valid Recorder JSON that DevTools can open and inspect.
     - Extension steps become `customStep { name: "webcrawler.<type>", parameters: <step> }`.
     - Per-step extensions on standard steps travel in a trailing `customStep "webcrawler.meta"`, keyed by step index.
     - Flow identity travels in a leading `customStep "webcrawler.flow"`.
   - The round trip flow → Recorder → flow is **lossless**. A test asserts this on a full filings flow (tile → paginate → forEach →
     extract + download, plus an `httpRequest` API step).

3. **The executor is our own Crawlee/Playwright interpreter, not `@puppeteer/replay`'s `Runner`.**
   - The runner targets Puppeteer, while we need Crawlee queues, Playwright, and HTTP/Cheerio modes.
   - The `RunnerExtension` hook stays an option for a debug tool that replays a flow in DevTools.

## Why both Playwright and `@puppeteer/replay`

They do different jobs, so they do not compete here.

| | Playwright | `@puppeteer/replay` |
|---|---|---|
| Job in this project | Drives the browser: **Recording**, **Replay**, **Watch replay**, **Unattended test** | Converts files to and from the Chrome DevTools Recorder format |
| Where | `packages/recorder`, `packages/executor`, `packages/cli`, `packages/web` | `packages/dsl/src/recorder.ts` only |
| Starts a browser | Yes | Never; its own runner is not used (decision 3) |

- **Why Playwright drives the browser:** the executor design uses Crawlee's Playwright crawler
  ([design.md](../design.md) §4). Playwright also gives one API for Chromium, Firefox and WebKit, auto-waiting
  locators, and the tracing and HAR capture the recorder relies on. Using Puppeteer as well would mean two browser
  drivers doing the same job.
- **Why `@puppeteer/replay` is still here:** Playwright has no equivalent. Its recorder (codegen) writes code, and it has
  no JSON recording format that other tools read. The DevTools Recorder JSON format is the only widely used one: it is
  built into every copy of Chrome, and `@puppeteer/replay` is the reference parser and schema for it (Apache-2.0, from the
  Chrome DevTools team). Using it lets people bring recordings made in stock Chrome and open our flows in DevTools.
- **What it costs:** one small dependency at the import and export edge. Puppeteer itself is **not installed**: it is an
  optional peer dependency of `@puppeteer/replay`, and only its runner needs it.
- **If DevTools import and export are ever dropped,** `@puppeteer/replay` goes with them and nothing else changes,
  because no other package imports it.

## Consequences

- We keep the Recorder's step vocabulary and selector model and can exchange recordings with Chrome DevTools, without being
  limited by its parser.
- Our flow files are **not** directly loadable by DevTools. They have to go through `exportToRecorder`. This is deliberate.
- Follow-ups for Phase 2:
  - Zod schemas for the full step set, including Recorder step fields the spike types didn't cover.
  - On export, clamp `timeout` values above 30 s and carry the original in `webcrawler.meta`, because export currently fails
    replay's parser for long timeouts.
  - Replace the index-keyed meta with `id`-keyed meta so manual edits in DevTools can't misalign it.
  - Move the adapter from the spike into `packages/dsl`.

## Implementation notes (Phase 2, 2026-12-08)

All four follow-ups are done in [`packages/dsl`](../../packages/dsl). Differences from the plan above:

- **Step metadata travels next to its step, not in a trailing list.** Each standard step is exported as a pair:
  `customStep "webcrawler.step"` (id, mode, fingerprint, original timeout) followed by the step itself. A Recorder step
  has nowhere to hold an `id`, so an id-keyed list could not say which step an id belongs to. Keeping the pair adjacent
  means a step dragged in DevTools keeps its metadata, as long as the pair moves together. A test checks this. A meta
  step that isn't followed by a standard step is rejected on import.
- **`id` is required on every step.** Heal patches, heal events and the promotion rule all address steps by id. Plain
  DevTools recordings get generated ids (`click-1`, `waitForElement-2`, …) on import.
- **A flow holds an ordered list of `strategies`** (for example `api` first, then `ui`), so one versioned file covers both
  the API shortcut and its UI fallback. Export writes one strategy at a time (the first `ui` one by default). The others
  travel in the `webcrawler.flow` metadata, so the round trip keeps the whole flow.
- The format tag is now `webcrawler.flow/v1`.
- Timeouts up to 10 minutes are allowed. Export clamps them to 30 s, and import restores the original value.
- Recorder `customStep`s are not allowed inside canonical flows. Our own steps are first-class types, and import rejects
  customSteps from other tools.
