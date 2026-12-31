# ADR 0004: Crawlee runs every Replay, with its defaults

Status: accepted, 2026-12-10

A Recording is made in a plain Playwright browser with a person at it, and saved as a Workflow (JSON). Every Replay of
that Workflow (the Unattended test, scheduled Replays, and the Watch replay a person follows to see what went wrong) runs
it through Crawlee's `PlaywrightCrawler`: Crawlee launches and owns the browser, and our step interpreter runs the
Workflow on the page it hands over, step by step. The Unattended test runs hidden, as a scheduled Replay does, so it tests
the same thing the schedule will run.

Crawlee's defaults stand, including how it presents a hidden browser: a generated browser fingerprint (or a fixed desktop
User-Agent instead of "HeadlessChrome") and no automation flag. This replaces the earlier rule that Replays send the
browser's own User-Agent and that the code adds no workaround for sites that refuse hidden browsers. A User-Agent the
person sets on a Workflow still wins.

What is set on Crawlee, so the Workflow is the only script:
- `skipNavigation`: Crawlee opens no page itself; the Workflow's own navigate step does.
- A failure is caught inside the request handler and reported once: Crawlee does not rerun a Workflow on its own.
- A fresh incognito context per Replay, with the Workflow's extra headers; nothing is stored on disk.
- Chrome's sandbox on (off only as root on Linux, where Chrome cannot use it).
- Memory and CPU are not measured (added 2026-12-31): Crawlee uses them to choose how many pages to open at once, and a
  Replay has one. On Windows it held every Replay up for seconds, to list the processes through PowerShell.

## Considered Options

- **Our own Playwright launcher for every Replay** (the state before): same steps, but the scheduled engine would not be
  the one a person tests with, and sites that refuse hidden browsers stayed out of reach.
- **Crawlee with its disguise turned off**: not possible in full. Crawlee always adds
  `--disable-blink-features=AutomationControlled`, and sets its fixed User-Agent on a hidden browser unless one is given.
- **Crawlee for hidden Replays only, Playwright for the Watch replay**: two engines that can behave differently, which
  is what the Watch replay exists to rule out.

## Consequences

- A site sees a hidden Replay as an ordinary desktop browser. Check a site's terms before crawling it (README).
- One code path runs every Replay (`packages/executor/src/engine.ts`); the executor no longer reuses a browser between
  Replays, so each Replay starts a browser of its own.
- Crawlee's request queue, retries and concurrency are not used yet: a Replay is one job. They are there when scheduling
  (Phase 9) needs them.
