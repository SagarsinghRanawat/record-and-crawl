# Webcrawler: guide for agents

A person records a **Workflow** once in a browser; the crawler then repeats it by itself and collects **Items**.

## Words

[GLOSSARY.md](GLOSSARY.md) is the project's vocabulary. Use its terms in new code, UI text, docs and commit messages.
The code uses these terms (renamed in stages 1 and 2). Only the on-disk names still say *flow*, *bundle*, *record* and
*run*: file names, format tags, JSON keys and Item columns; renaming them is stage 3 (see the top of
[docs/implementation-plan.md](docs/implementation-plan.md)).

## Where things live

| Package | Holds |
|---|---|
| `packages/dsl` | The Workflow file format: schema, validation, request identity parsing |
| `packages/settings` | The `WEBCRAWLER_*` environment settings, read in one place |
| `packages/recordings` | The Recording format and the Recording folder: the only code that knows a folder's files and names |
| `packages/recorder` | Opens the browser for a Recording; the in-page toolbar is plain browser JS in `injected/recorder.js` |
| `packages/compiler` | Turns a Recording into a Workflow |
| `packages/executor` | Replays a Workflow and collects Items |
| `packages/cli` | The `npm run wc -- <command>` tool, and end-to-end tests that span packages |
| `packages/tutorial` | The guided recorder tutorial (lessons, answer keys, coach); the CLI and the web app both start it |
| `packages/web` | The local web app started by `npm start` |
| `fixtures/site` | The **Practice site** every test runs against |
| `recordings/` | The user's own Recordings; leave them untouched unless asked |

Settled decisions are in [docs/adr](docs/adr); the overall design and phase plan are in [docs/design.md](docs/design.md) and
[docs/implementation-plan.md](docs/implementation-plan.md).

## Working rules

- **Done means `npm run check` passes**: lint, typecheck, all tests, license check. One test file:
  `npx vitest run packages/executor/test/replay.test.ts`.
- **Tests use the Practice site only**, never a real website. A new recorder or replay behaviour gets a page or control
  on the Practice site (`fixtures/site/src`) and a test against it.
- **Workflows are shared files**: they carry no passwords, cookies, tokens or authorization headers. Replays send the
  browser's own User-Agent by default. A browser-like User-Agent is only ever set per Workflow, by the person, who takes the
  IP-blocking risk (README, "Sites that refuse hidden browsers"). The code never adds one on its own.
- **Sites that refuse hidden browsers** (sgx.com, sec.gov answer 403) are expected: the answer is a Watch replay, or the
  person's own per-Workflow User-Agent (above). The code adds no workaround of its own.
- **The recorder saves only what the person did**: events a page fires on its own (`isTrusted === false`) are ignored.
- **Licenses**: no GPL, AGPL or SSPL dependencies; LGPL and permissive licenses are fine.
- **Commit messages** say what changed for the user, in plain English (see `git log`).
