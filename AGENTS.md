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
| `packages/tutorial` | The guided recorder tutorial (lessons, answer keys, coach); the CLI starts it |
| `packages/web` | The local web app started by `npm start`: views Recordings and their Items, and replays them; it does not record |
| `packages/mcp` | The MCP server a chat app's agent uses to create Workflows (`.mcp.json`, the `/extract-data` skill), and the local page where the person approves |
| `plugin/` | What a person installs in Claude Code (`.claude-plugin/marketplace.json` offers it). Built by `npm run build-plugin` from the packages and the skill, and committed: run it after changing either; edit only `plugin.json` and `server/start.mjs` by hand |
| `fixtures/site` | The **Practice site** every test runs against |
| `recordings/` | The user's own Recordings; leave them untouched unless asked |

Settled decisions are in [docs/adr](docs/adr); the overall design and phase plan are in [docs/design.md](docs/design.md) and
[docs/implementation-plan.md](docs/implementation-plan.md).

## Working rules

- **Code follows [CODING_STANDARDS.md](CODING_STANDARDS.md)**: ESLint enforces its checkable rules (see §1 there), and a violation is fixed, never disabled; `/code-review` checks the rest.
- **Done means `npm run check` passes**: lint, typecheck, all tests, license check. (An `implementer` subagent runs its Brief's checks; its orchestrator runs this one.) One test file:
  `npx vitest run packages/executor/test/replay.test.ts`.
- **Tests use the Practice site only**, never a real website. A new recorder or replay behaviour gets a page or control
  on the Practice site (`fixtures/site/src`) and a test against it.
- **Workflows are shared files**: they carry no passwords, cookies, tokens or authorization headers.
- **One engine for every Replay**: a Recording uses plain Playwright (`launchBrowser`); every Replay (Unattended test,
  scheduled, Watch replay) runs the Workflow JSON through Crawlee (`packages/executor/src/engine.ts`) with its defaults,
  disguise included ([ADR 0004](docs/adr/0004-crawlee-runs-every-replay.md)). Do not add a second way to run a Workflow.
- **The agent finds what entries have in common; the code follows the Workflow**: no rules in the code for one website or one
  kind of element. An agent may choose only how the marked List and Fields are found, never steps, values or code, and a Replay
  checks its choice; a Recording it made cannot be approved without that. The recorder's two rules for tables serve only
  Recordings made without an agent; do not extend them ([ADR 0006](docs/adr/0006-agent-chooses-selectors-code-checks.md)).
- **No downloads the project does not need**: it runs on the Chrome (or Edge) already installed on the computer, on Windows, macOS and Linux; CI checks all three. Do not install
  browsers, browser drivers or system packages (`npx playwright install`, `install-deps`, chromedriver, Edge drivers,
  etc.), and add no dependency that downloads binaries when installed. If a task truly needs one, stop and ask first:
  name what would be downloaded, from where, about how large, why it is needed, and what happens without it.
- **The recorder saves only what the person did**: events a page fires on its own (`isTrusted === false`) are ignored.
  An agent acting for the person uses real input too, and its marks come only from the MCP server ([ADR 0005](docs/adr/0005-chat-agent-records-workflows.md)).
- **Licenses**: no GPL, AGPL or SSPL dependencies; LGPL and permissive licenses are fine.
- **Commit messages** say what changed for the user, in plain English (see `git log`).
