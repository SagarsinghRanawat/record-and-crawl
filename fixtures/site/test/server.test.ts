import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FILINGS, NOTICES, startFixtureSite, TOTAL_PAGES, type FixtureSite } from "../src/index.js";

let site: FixtureSite;
beforeAll(async () => {
  site = await startFixtureSite({ apiDelayMs: 0 });
});
afterAll(() => site.close());

describe("fixture site", () => {
  it("serves the markets and filings pages", async () => {
    expect(await (await fetch(`${site.url}/markets`)).text()).toContain("<h1>Markets</h1>");
    expect(await (await fetch(`${site.url}/filings`)).text()).toContain('class="filings-list"');
  });

  it("serves paginated JSON covering every filing exactly once", async () => {
    const ids: string[] = [];
    for (let p = 1; p <= TOTAL_PAGES; p++) {
      const res = (await (await fetch(`${site.url}/api/filings?page=${p}`)).json()) as { data: { id: string }[] };
      ids.push(...res.data.map((d) => d.id));
    }
    expect(ids).toEqual(FILINGS.map((f) => f.id));
  });

  it("serves valid PDFs for known filings only", async () => {
    const ok = await fetch(`${site.url}${FILINGS[0]!.file}`);
    expect(ok.headers.get("content-type")).toBe("application/pdf");
    const bytes = Buffer.from(await ok.arrayBuffer());
    expect(bytes.subarray(0, 8).toString()).toBe("%PDF-1.4");
    expect(bytes.toString("latin1")).toContain(`(${FILINGS[0]!.id})`);
    expect((await fetch(`${site.url}/docs/F-2026-9999.pdf`)).status).toBe(404);
  });

  it("serves the one-page notices list and its PDFs", async () => {
    const html = await (await fetch(`${site.url}/notices`)).text();
    expect(html.match(/<article class="notice">/g)).toHaveLength(NOTICES.length);
    expect(html).not.toMatch(/next/i);
    const ok = await fetch(`${site.url}${NOTICES[0]!.file}`);
    expect(ok.headers.get("content-type")).toBe("application/pdf");
    expect((await fetch(`${site.url}/docs/notices/N-9999.pdf`)).status).toBe(404);
  });
});
