import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser } from "playwright";
import { validateFlow, type Flow } from "@webcrawler/dsl";
import { launchBrowser, replayFlow } from "../src/index.js";

let server: Server;
let url: string;
let browser: Browser;

beforeAll(async () => {
  // Echoes the request headers it got back into the page.
  server = createServer((req, res) => {
    const esc = (v: unknown) => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;");
    res.writeHead(200, { "content-type": "text/html" });
    res.end(`<html><body><p id="ua">${esc(req.headers["user-agent"])}</p><p id="from">${esc(req.headers.from)}</p></body></html>`);
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  browser = await launchBrowser();
});
afterAll(async () => {
  await browser.close();
  await new Promise((r) => server.close(r));
});

function echoFlow(request?: Flow["request"]): Flow {
  const r = validateFlow({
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
  return r.flow;
}

describe("request identity", () => {
  it("sends the flow's User-Agent and extra headers on every request", async () => {
    const { records } = await replayFlow(echoFlow({ userAgent: "Example Research research@example.com", headers: { From: "research@example.com" } }), { browser });
    expect(records).toEqual([{ ua: "Example Research research@example.com", from_header: "research@example.com" }]);
  });

  it("leaves the browser's own User-Agent when the flow sets none", async () => {
    const { records } = await replayFlow(echoFlow(), { browser });
    expect(records[0]!.ua).toMatch(/Chrome/);
    expect(records[0]!.from_header).toBe("");
  });
});
