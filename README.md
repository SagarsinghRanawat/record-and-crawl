# Webcrawler

Record a website once, then crawl it deterministically: the LLM is only used to build a flow and to repair it when the
site changes. Design: [docs/design.md](docs/design.md) · Plan and status: [docs/implementation-plan.md](docs/implementation-plan.md) ·
Flow format: [ADR 0001](docs/adr/0001-flow-format.md).

## Quick start

Runs on Windows, macOS and Linux. Requires Node 22+ and Google Chrome or Microsoft Edge. Nothing else is downloaded: `npm install` fetches no browser or driver, and the
crawler uses the Chrome already on the computer, or Edge when there is no Chrome (set `WEBCRAWLER_BROWSER_CHANNEL=msedge` to always use Edge).

```sh
npm install
npm run wc -- tutorial                 # learn recording on a practice site on this computer (about 10 minutes)
npm run wc -- record https://example.com/filings
npm start                              # see your Recordings and their Items, and replay them
```

1. **Record**: a browser window opens at the start page. Click through to the list, mark it with the toolbar (two
   entries, then each value with your own key) and press *Finish recording*. A page that is not a list gives one Item.
   The crawler then replays it on its own (the Unattended test). Or let a chat agent record it: see below.
2. **View and replay**: `npm start` opens <http://127.0.0.1:4310/>. It lists every Recording in
   `recordings/<market>-<source>-<time>/` with its Unattended test, its Items, and buttons for a hidden Replay or a
   Watch replay. It does not record.

The server is a local demo: it listens on 127.0.0.1 only and runs one Replay at a time.

## Ask a chat agent for data

Install it in Claude Code (needs Node 22 or newer, git, and Google Chrome or Microsoft Edge; it downloads about 100 MB of npm packages, and no browser):

```
/plugin install webcrawler --marketplace SagarsinghRanawat/record-and-crawl
```

Restart Claude Code, then ask from any folder:

```
/webcrawler:extract-data <website address> <what to collect>
```

Your Workflows are kept in `webcrawler/recordings` in your home folder. Updating or uninstalling the plugin leaves them alone.

**In a checkout of this project** no plugin is needed: open the folder in Claude Code after `npm install`, allow the
`webcrawler` server when it asks, and the command is `/extract-data`. Workflows are then kept in the checkout's `recordings/`.

The agent finds the data in a browser window you can see, records the steps, and chooses how the values are found again, which
the program checks on the website. It then replays the steps while you watch, and asks for your approval on a page in your own
browser. The result is a saved Workflow. Ask for the same data later and
the Workflow runs without the agent browsing again. The agent stays on the website you named unless you allow another, and the
program refuses to type into password and payment fields. When the agent goes a while without getting closer to the data,
the program pauses it and asks you, on a page in your browser, whether to let it go on: you can stop it there, or tell it
where to look. How and why: [ADR 0005](docs/adr/0005-chat-agent-records-workflows.md).

To look through your data, say so, or accept when the agent offers: it opens the viewer in your browser, a page with every
Workflow and its Items, where you can also replay or delete them. The viewer closes with the chat.

New to it? `/extract-data tutorial` runs three short lessons on the Practice site: watch a request from start to
approval, write one yourself, and steer an agent that goes the wrong way. Its Workflows are deleted at the end.

For Codex, add this to `.codex/config.toml` in this folder (Codex reads it once the project is trusted) and ask it to use
the `extract-data` skill. This has not been tried in Codex yet.

```toml
[mcp_servers.webcrawler]
command = "node"
args = ["--import", "tsx", "--conditions=source", "packages/mcp/src/main.ts"]
startup_timeout_sec = 30
```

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
| `WEBCRAWLER_BROWSER_CHANNEL` | unset | Browser to use: `chromium` (Playwright's bundled one), `chrome` or `msedge`. Unset: Playwright's bundled Chromium if it was installed, otherwise Chrome, otherwise Edge. |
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
| `packages/tutorial` | The guided recorder tutorial: lessons, answer keys and coach, started by the CLI |
| `packages/mcp` | The MCP server a chat agent uses to make, check and replay Workflows, and the page where the person approves them |
| `packages/web` | Local web server (`npm start`): the Recordings list, their Items, Replays and Watch replays |
| `fixtures/site` | Local test site copying the filings pattern (tile → paginated list → PDFs, plus a JSON API), a registry-style table and a one-page notices list |
