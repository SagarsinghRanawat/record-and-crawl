import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser } from "playwright";
import { validateWorkflow, type Workflow } from "@webcrawler/dsl";
import { launchBrowser, NO_ITEMS_WARNING, replayWorkflow, type ReplayEvent } from "../src/index.js";

let server: Server;
let url: string;
let browser: Browser;

// Three pages. On the last one "Next" stays, styled per `mode`: inert (href="#", no handler) or class-disabled.
beforeAll(async () => {
  server = createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://x");
    const n = Number(u.searchParams.get("p") ?? "1");
    const mode = u.searchParams.get("mode") ?? "inert";
    const last = n >= 3;
    const next = last
      ? mode === "inert"
        ? `<a class="next" href="#">Next</a>`
        : `<a class="next pager-link--disabled" href="?p=${n}&mode=${mode}">Next</a>`
      : `<a class="next" href="?p=${n + 1}&mode=${mode}">Next</a>`;
    res.writeHead(200, { "content-type": "text/html" });
    res.end(`<ul>${[1, 2].map((i) => `<li class="row">p${n}-${i}</li>`).join("")}</ul>${next}`);
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  browser = await launchBrowser();
});
afterAll(async () => {
  await browser.close();
  await new Promise((r) => server.close(r));
});

function listWorkflow(mode: string, maxPages = 10, item = "li.row"): Workflow {
  const r = validateWorkflow({
    flowFormat: "webcrawler.flow/v1",
    flowId: "pages",
    version: 1,
    title: "Pages",
    source: { country: "ZZ", name: "Pages", url },
    target: { schema: "custom", fields: [{ name: "text", type: "string" }] },
    timeout: 2000,
    strategies: [
      {
        id: "ui",
        kind: "ui",
        steps: [
          { id: "open", type: "navigate", url: `${url}?p=1&mode=${mode}` },
          {
            id: "pages",
            type: "paginate",
            strategy: "nextButton",
            selectors: [["a.next"]],
            maxPages,
            steps: [{ id: "each", type: "forEach", as: "item", itemSelectors: [[item]], steps: [{ id: "read", type: "extract", scope: "item", fields: [{ field: "text" }] }] }],
          },
        ],
      },
    ],
  });
  if (!r.ok) throw new Error(JSON.stringify(r.issues));
  return r.workflow;
}

describe("how a replay knows the list has ended", () => {
  it("a next link that does nothing on the last page ends the list (no timeout error)", async () => {
    const events: ReplayEvent[] = [];
    const r = await replayWorkflow(listWorkflow("inert"), { browser, onEvent: (e) => events.push(e) });
    expect(r.items).toHaveLength(6);
    expect(r.ended).toBe("last-page");
    expect(events.find((e) => e.type === "end")).toMatchObject({ page: 3, reason: expect.stringMatching(/changed nothing/) });
  });

  it("a next link disabled by a class ends the list without clicking", async () => {
    const events: ReplayEvent[] = [];
    const r = await replayWorkflow(listWorkflow("class"), { browser, onEvent: (e) => events.push(e) });
    expect(r.items).toHaveLength(6);
    expect(events.find((e) => e.type === "end")).toMatchObject({ reason: "the next-page control is disabled" });
  });

  it("says when it stopped at a limit instead", async () => {
    expect((await replayWorkflow(listWorkflow("inert", 2), { browser })).ended).toBe("max-pages");
    expect((await replayWorkflow(listWorkflow("inert"), { browser, maxItems: 3 })).ended).toBe("max-items");
  });
});

describe("a replay that finds no items", () => {
  it("still finishes, with a warning for the person to judge", async () => {
    const r = await replayWorkflow(listWorkflow("inert", 10, "li.gone"), { browser });
    expect(r.items).toHaveLength(0);
    expect(r.ended).not.toBe("stopped");
    expect(r.warnings).toEqual([NO_ITEMS_WARNING]);
  });

  it("has no warning when items are found", async () => {
    expect((await replayWorkflow(listWorkflow("inert"), { browser })).warnings).toEqual([]);
  });
});
