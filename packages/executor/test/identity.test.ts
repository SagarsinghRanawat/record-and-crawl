import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { validateWorkflow, type Workflow } from "@webcrawler/dsl";
import { replayWorkflow } from "../src/index.js";

let server: Server;
let url: string;

beforeAll(async () => {
  // Echoes the request headers it got back into the page.
  server = createServer((req, res) => {
    const esc = (v: unknown) => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;");
    res.writeHead(200, { "content-type": "text/html" });
    res.end(`<html><body><p id="ua">${esc(req.headers["user-agent"])}</p><p id="from">${esc(req.headers.from)}</p></body></html>`);
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
});
afterAll(async () => {
  await new Promise((r) => server.close(r));
});

function echoWorkflow(request?: Workflow["request"]): Workflow {
  const r = validateWorkflow({
    flowFormat: "webcrawler.flow/v1",
    flowId: "echo",
    version: 1,
    title: "Echo",
    source: { country: "ZZ", name: "Echo", url },
    target: { schema: "custom", fields: [{ name: "ua", type: "string" }, { name: "from_header", type: "string" }] },
    ...(request ? { request } : {}),
    strategies: [
      {
        id: "ui",
        kind: "ui",
        steps: [
          { id: "open", type: "navigate", url },
          { id: "read", type: "extract", fields: [{ field: "ua", selectors: [["#ua"]] }, { field: "from_header", selectors: [["#from"]] }] },
        ],
      },
    ],
  });
  if (!r.ok) throw new Error(JSON.stringify(r.issues));
  return r.workflow;
}

describe("request identity", () => {
  it("sends the flow's User-Agent and extra headers on every request", async () => {
    const { items } = await replayWorkflow(echoWorkflow({ userAgent: "Example Research research@example.com", headers: { From: "research@example.com" } }));
    expect(items).toEqual([{ ua: "Example Research research@example.com", from_header: "research@example.com" }]);
  });

  // ADR 0004: with no User-Agent on the Workflow, Crawlee presents a desktop browser, never "HeadlessChrome".
  it("presents a desktop browser, not a headless one, when the workflow sets no User-Agent", async () => {
    const { items } = await replayWorkflow(echoWorkflow());
    expect(items[0]!.ua).toMatch(/^Mozilla\/5\.0 /);
    expect(items[0]!.ua).not.toMatch(/Headless/);
    expect(items[0]!.from_header).toBe("");
  });
});
