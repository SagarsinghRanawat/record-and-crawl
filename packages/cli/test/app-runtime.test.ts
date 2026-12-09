/**
 * `npm start` and `npm run wc` run the code through tsx, which names functions with an `__name(...)` helper. A function
 * declared inside code sent to the page (page.evaluate) then calls a helper the page does not have, and the Replay fails
 * with "__name is not defined". The other tests do not compile that way, so this one replays through the CLI as the app
 * runs it: a Workflow whose next-page control is found by its text (the sec.gov shape), on the Practice site.
 */
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, expect, it } from "vitest";
import { FEED_ROWS, startFixtureSite, type FixtureSite } from "@webcrawler/fixture-site";

const run = promisify(execFile);
const ROOT = resolve(import.meta.dirname, "../../..");

let site: FixtureSite;
let dir: string;
beforeAll(async () => {
  site = await startFixtureSite();
  dir = mkdtempSync(join(tmpdir(), "wc-runtime-"));
});
afterAll(async () => {
  await site.close();
  rmSync(dir, { recursive: true, force: true });
});

it("replays a list across pages when run the way the app runs", async () => {
  const workflow = {
    flowFormat: "webcrawler.flow/v1",
    flowId: "feed",
    version: 1,
    title: "Feed",
    source: { country: "ZZ", name: "Feed", url: site.url },
    target: { schema: "custom", fields: [{ name: "title", type: "string" }] },
    timeout: 5000,
    strategies: [
      {
        id: "ui",
        kind: "ui",
        steps: [
          { id: "open", type: "navigate", url: `${site.url}/filings-feed?start=0` },
          {
            id: "pages",
            type: "paginate",
            strategy: "nextButton",
            selectors: [["form > input:last-child"]],
            fingerprint: { tag: "input", text: "Next 5" },
            steps: [{ id: "each", type: "forEach", as: "item", itemSelectors: [["li.feed-row"]], steps: [{ id: "read", type: "extract", scope: "item", fields: [{ field: "title", selectors: [[".feed-title"]] }] }] }],
          },
        ],
      },
    ],
  };
  const file = join(dir, "feed.flow.json");
  const out = join(dir, "items.json");
  writeFileSync(file, JSON.stringify(workflow));
  const tsx = join(ROOT, "node_modules", "tsx", "dist", "cli.mjs");
  const r = await run(process.execPath, [tsx, "--conditions=source", "packages/cli/src/main.ts", "replay", file, "--out", out], { cwd: ROOT, timeout: 90_000 }).catch(
    (e: { stdout: string; stderr: string }) => e,
  );
  expect(`${r.stdout}\n${r.stderr}`).not.toContain("__name");
  expect(`${r.stdout}`).toContain(`${FEED_ROWS.length} Items`);
}, 120_000);
