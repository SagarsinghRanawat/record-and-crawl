# Webcrawler

Record a website once, then crawl it deterministically: the LLM is only used to build a flow and to repair it when the
site changes. Design: [docs/design.md](docs/design.md) · Plan and status: [docs/implementation-plan.md](docs/implementation-plan.md) ·
Flow format: [ADR 0001](docs/adr/0001-flow-format.md).

## Quick start

Requires Node 22+ and Chrome or Edge (or run `npx playwright install chromium` once).

```sh
npm install
npm start
```

`npm start` opens <http://127.0.0.1:4310/> in your browser. From there:

1. **Start the tutorial** to learn recording on a practice site that runs on this computer (about 10 minutes).
2. **Record a website**: enter its start page and press *Start recording*. Mark each value you want and give it your
   own key (a name is suggested), or pick the *Filings preset* under *Optional details*. A page that is not a list
   gives one record. Market (country code) and source name are optional too (defaults: `ZZ` and the site's address).
   A browser window opens: click through to the list, mark it with the toolbar and press *Finish recording*.
   No site in mind? *Use the practice site* fills the form in for you.
3. The crawler replays your recording on its own and lists it under **Recordings**: whether it replays, the records it
   found, and a *Replay all* button for a full run. Files are saved in `recordings/<market>-<source>-<time>/`.

The server is a local demo: it listens on 127.0.0.1 only and runs one recording at a time.

## Setup

Requires Node 22+ and a Chromium-based browser (Chrome or Edge is used if Playwright's bundled Chromium isn't installed).

```sh
npm ci
npm run check        # lint, typecheck, tests, license and image checks
```

### Settings

All settings are optional environment variables. An invalid value stops the command with a message naming it.

| Variable | Default | What it does |
|---|---|---|
| `WEBCRAWLER_BROWSER_CHANNEL` | unset | Browser to use: `chromium` (Playwright's bundled one), `chrome` or `msedge`. Unset: bundled Chromium, then Chrome, then Edge. |
| `WEBCRAWLER_SNAPSHOT_MAX_MB` | `2` | Largest page snapshot kept for one action. A larger one is skipped; the action is still recorded, with a note. |
| `WEBCRAWLER_RECORDING_SNAPSHOTS_MAX_MB` | `50` | Total size of the page snapshots kept for one Recording. Past it, further snapshots are skipped and noted the same way. |

## Record → compile → replay

New to recording? Run the guided tutorial first. It opens a browser on a practice site running on this computer and
walks you through marking list entries, fields and the next page, with feedback on every step (about 10 minutes):

```sh
npm run wc -- tutorial
```

```sh
# 1. Start the local fixture site (or use a real public site)
npm run fixture-site                    # http://127.0.0.1:4173/markets

# 2. Record: a browser opens; click through to the list, then use the toolbar (bottom-right) to
#    mark two list items, each field, the next-page control and the dedupe key, then "Finish recording".
npm run wc -- record http://127.0.0.1:4173/markets --out recordings/fixture

# 3. Compile the recording into a draft flow (no LLM)
npm run wc -- compile recordings/fixture --country GB --source-name "Fixture Exchange"

# 4. Replay the flow and check it against the values you marked
npm run wc -- replay recordings/fixture/flow.draft.json --golden recordings/fixture --out recordings/fixture/records.json

# or replay the Recording folder itself (its Workflow, compiled if it has none yet)
npm run wc -- replay recordings/fixture
```

`record` ends with the Unattended test: it compiles the Workflow and replays about two pages in a visible browser window (add `--headless`
to hide it), then says whether the values you marked come out again (`--skip-check` turns this off). The window is
visible so that sites which refuse hidden browsers can still be tested; a passing test does not promise that a hidden
Replay (Replay all, scheduled Replays) works, and the crawler says so after every test. `replay` says how many Items it found, why it
ended (last page, a limit reached, done, stopped) and any warnings, such as "No items extracted". Add `--headed` to
`replay` to watch it run. Each recording folder holds `bundle.json`, per-step DOM snapshots and
screenshots, `network.har` and a Playwright `trace.zip` (`npx playwright show-trace recordings/fixture/trace.zip`).

### Sites that refuse hidden browsers

Some sites answer `403` to a hidden (headless) browser. The Unattended test runs in a visible window, so it can pass
where a hidden Replay is refused: try **Replay all** once after recording, and use **Watch replay** (or `--headed`)
if it fails. Replays send the browser's own User-Agent by default.

For a few sites, setting a browser-like User-Agent on that one Workflow can get a hidden Replay through. Do it under
*Headers* in the web app or with `record --user-agent "..."`, for example
`Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/<version>.0.0.0 Safari/537.36`.

> **Risk:** sites that detect this may block your IP address, and some forbid it. sec.gov, for one, asks automated
> clients to declare a company name and contact email in the User-Agent instead. Check a site's terms before you use it.

## Packages

| Package | Role |
|---|---|
| `packages/dsl` | Flow schema, validation, JSON Patch helpers, Chrome DevTools Recorder converter |
| `packages/settings` | The `WEBCRAWLER_*` environment settings, read in one place |
| `packages/recordings` | The Recording format and the Recording folder: create, open and list folders, checked reads and writes |
| `packages/recorder` | Recording session, injected recorder + annotation toolbar |
| `packages/compiler` | Recording → draft flow (rule-based; LLM steps in Phase 7) |
| `packages/executor` | Replay (grows into the full executor in Phase 4), golden-value check |
| `packages/cli` | `record`, `compile`, `replay`, `tutorial` |
| `packages/tutorial` | The guided recorder tutorial: lessons, answer keys and coach, used by the CLI and the web app |
| `packages/web` | Local demo web server (`npm start`): home page to start a recording or the tutorial, recordings list, replay |
| `fixtures/site` | Local test site copying the filings pattern (tile → paginated list → PDFs, plus a JSON API), a registry-style table and a one-page notices list |
