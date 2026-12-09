/**
 * The Field rules (reserved names, the custom key pattern, the filings Fields, the required filings Fields and the
 * default dedupe key) come from the format package: a key the toolbar accepts compiles into a valid Workflow, and a
 * key it refuses would be refused there too.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { compileDraft } from "@webcrawler/compiler";
import { EXTRACTABLE_ROOT_FIELDS, RESERVED_FIELD_NAMES, type FieldSchema, type Workflow } from "@webcrawler/dsl";
import { startRecording, type RecordingSession } from "@webcrawler/recorder";

const PAGE = `<!doctype html><html><body style="font:16px sans-serif;padding:40px">
<h1 id="headline">Annual report 2026</h1>
<p><a id="doc" href="/files/annual-2026.pdf" data-id="F-2026-1">Download the report</a></p>
</body></html>`;

let server: Server;
let url: string;
let dir: string;
beforeAll(async () => {
  server = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/html" });
    res.end(PAGE);
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  dir = mkdtempSync(join(tmpdir(), "wc-field-rules-"));
});
afterAll(async () => {
  await new Promise((r) => server.close(r));
  rmSync(dir, { recursive: true, force: true });
});

let n = 0;
async function record(schema: FieldSchema): Promise<RecordingSession> {
  n += 1;
  const session = await startRecording({ url, outDir: join(dir, `rec-${n}`), headless: true, openToolbarForTests: true, schema });
  await session.page.locator("#headline").waitFor();
  await session.page.locator('button[data-mode="field"]').click();
  return session;
}

const compile = async (session: RecordingSession) => {
  const r = compileDraft(await session.current(), { country: "GB", sourceName: "Practice site" });
  return { issues: r.issues, workflow: r.workflow as unknown as Workflow };
};

describe("custom keys", () => {
  it("refuses every reserved name in the toolbar, and a key it accepts compiles into a valid Workflow", async () => {
    const session = await record("custom");
    const { page } = session;
    try {
      await page.locator("#headline").click();
      for (const name of RESERVED_FIELD_NAMES) {
        await page.locator("#field-key").fill(name);
        await page.locator("#save-field").click();
        await expect.poll(() => page.locator("#field-msg").textContent()).toContain(`“${name}” is added to every Item`);
      }
      expect((await session.current()).annotations.fields).toEqual([]);

      await page.locator("#field-key").fill("headline");
      await page.locator("#save-field").click();
      await expect.poll(async () => (await session.current()).annotations.fields.map((f) => f.field)).toEqual(["headline"]);
      const r = await compile(session);
      expect(r.issues).toEqual([]);
      expect(r.workflow.target.fields.map((f) => f.name)).toEqual(["headline"]);
    } finally {
      await session.stop();
    }
  });

  it("refuses a key longer than the Workflow format allows", async () => {
    const session = await record("custom");
    const { page } = session;
    try {
      await page.locator("#headline").click();
      await page.locator("#field-key").fill("k".repeat(65));
      await page.locator("#save-field").click();
      await expect.poll(() => page.locator("#field-msg").textContent()).toContain("Give this value a key");
      expect((await session.current()).annotations.fields).toEqual([]);
    } finally {
      await session.stop();
    }
  });
});

describe("the filings preset", () => {
  it("offers exactly the filings Fields of the Workflow format", async () => {
    const session = await record("filings");
    const { page } = session;
    try {
      await page.locator("#headline").click();
      const options = await page.locator("#field-name option").evaluateAll((os) => os.map((o) => (o as unknown as { value: string }).value));
      expect(options).toEqual([...EXTRACTABLE_ROOT_FIELDS, "__extra"]);
    } finally {
      await session.stop();
    }
  });

  it("refuses an extra_info key the Workflow format would refuse", async () => {
    const session = await record("filings");
    const { page } = session;
    try {
      await page.locator("#headline").click();
      await page.locator("#field-name").selectOption("__extra");
      await page.locator("#extra-name").fill("k".repeat(65));
      await page.locator("#save-field").click();
      await expect.poll(() => page.locator("#field-msg").textContent()).toContain("extra_info key");
      expect((await session.current()).annotations.fields).toEqual([]);
    } finally {
      await session.stop();
    }
  });

  it("needs the required Fields before finishing, and picks the same default dedupe key as the compiled Workflow", async () => {
    const session = await record("filings");
    const { page } = session;
    try {
      await page.locator("#headline").click();
      await page.locator("#field-name").selectOption("title");
      await page.locator("#save-field").click();
      await page.locator("#finish").click();
      await expect.poll(() => page.locator("#status").textContent()).toContain("document_url");

      await page.locator("#doc").click();
      await page.locator("#field-name").selectOption("document_url");
      await page.locator("#save-field").click();
      await expect.poll(async () => (await session.current()).annotations.dedupeKey).toBe("document_url");
      expect((await compile(session)).workflow.target.dedupeKey).toBe("document_url");

      await page.locator("#doc").click();
      await page.locator("#field-name").selectOption("filing_id");
      await page.locator("#field-attr").selectOption("data-id");
      await page.locator("#save-field").click();
      await expect.poll(async () => (await session.current()).annotations.dedupeKey).toBe("filing_id");
      const r = await compile(session);
      expect(r.issues).toEqual([]);
      expect(r.workflow.target.dedupeKey).toBe("filing_id");
    } finally {
      await session.stop();
    }
  });
});
