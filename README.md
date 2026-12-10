# Webcrawler

Record a website once, then crawl it deterministically: the LLM is only used to build a flow and to repair it when the
site changes. Design: [docs/design.md](docs/design.md) · Plan and status: [docs/implementation-plan.md](docs/implementation-plan.md) ·
Flow format: [ADR 0001](docs/adr/0001-flow-format.md).

## Quick start

Requires Node 22+ and Google Chrome. Nothing else is downloaded: `npm install` fetches no browser or driver, and the
crawler uses the Chrome already on the computer (set `WEBCRAWLER_BROWSER_CHANNEL=msedge` to use Edge instead).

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
| `WEBCRAWLER_BROWSER_CHANNEL` | unset | Browser to use: `chromium` (Playwright's bundled one), `chrome` or `msedge`. Unset: Playwright's bundled Chromium if it was installed, otherwise Chrome. |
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

`record` ends with the Unattended test: it compiles the Workflow and replays about two pages in a hidden browser, exactly as
a scheduled Replay will, then says whether the values you marked come out again (`--skip-check` turns this off).
`replay` says how many Items it found, why it ended (last page, a limit reached, done, stopped) and any warnings, such as
"No items extracted". Add `--headed` to `replay` to watch it run, the way to see what went wrong in a hidden one. Each
recording folder holds `bundle.json`, per-step DOM snapshots and screenshots, `network.har` and a Playwright
`trace.zip` (`npx playwright show-trace recordings/fixture/trace.zip`).

### How a Replay runs

A Recording is made in a plain Playwright browser with a person at it. Every Replay after that (the Unattended test,
**Replay all**, scheduled Replays and **Watch replay**) runs the saved Workflow JSON, step by step, in a browser that
[Crawlee](https://crawlee.dev) launches: hidden, or visible for Watch replay. Crawlee's defaults stand, including how it
presents a hidden browser to a site (a desktop browser fingerprint and User-Agent instead of "HeadlessChrome", and no
automation flag); a User-Agent you set on a Workflow (*Headers* in the web app, `record --user-agent`) replaces it
([ADR 0004](docs/adr/0004-crawlee-runs-every-replay.md)).

> **Check a site's terms before you crawl it.** Some sites forbid automated access or ask automated clients to name
> themselves (sec.gov asks for a company name and contact email in the User-Agent), and a site that blocks crawlers may
> block your IP address.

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
