/**
 * Real-site regression (Companies House filing history, 2026-12-08), end to end on the registry-style fixture page:
 * a recording with the same user mistakes must still compile and replay every row on every page, with absolute PDF URLs.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { REGISTRY_COMPANY, REGISTRY_FILINGS, registryDocumentPath, startFixtureSite, type FixtureSite } from "@webcrawler/fixture-site";
import { startRecording } from "@webcrawler/recorder";
import { openRecordingFolder } from "@webcrawler/recordings";
import { checkRecording, describeCheck } from "../src/check.js";
import { driveRegistryRecording } from "../../recorder/test/drive.js";
import { main, type Io } from "../src/index.js";

let site: FixtureSite;
let dir: string;

const capture = () => {
  const lines: string[] = [];
  const io: Io = { out: (l) => lines.push(l), err: (l) => lines.push(l) };
  return { io, text: () => lines.join("\n") };
};

beforeAll(async () => {
  site = await startFixtureSite();
  dir = mkdtempSync(join(tmpdir(), "wc-reg-e2e-"));
  const session = await startRecording({ url: `${site.url}/registry/company/${REGISTRY_COMPANY}/filing-history`, outDir: join(dir, "recording"), headless: true, openToolbarForTests: true, schema: "filings" });
  await driveRegistryRecording(session.page);
  await session.finished;
});
afterAll(async () => {
  await site.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("registry table: record → compile → replay", () => {
  it("compiles, dropping the stray clicks", async () => {
    const c = capture();
    const code = await main(["compile", join(dir, "recording"), "--country", "GB", "--source-name", "Registry", "--out", join(dir, "flow.json")], c.io);
    expect(code).toBe(0);
    expect(c.text()).toContain("not on a link, button or control");
    expect(readFileSync(join(dir, "flow.json"), "utf8")).not.toContain('"type": "click"');
  });

  it("replays all rows of all pages with absolute PDF links", async () => {
    const c = capture();
    const code = await main(["replay", join(dir, "flow.json"), "--golden", join(dir, "recording"), "--out", join(dir, "records.json")], c.io);
    expect(c.text()).toContain("Golden check: ✓");
    expect(code).toBe(0);
    const records = JSON.parse(readFileSync(join(dir, "records.json"), "utf8")) as Record<string, string>[];
    expect(records).toHaveLength(REGISTRY_FILINGS.length);
    expect(records.map((r) => r.document_url)).toEqual(REGISTRY_FILINGS.map((f) => `${site.url}${registryDocumentPath(f)}`));
    expect(records[59]).toMatchObject({ filing_date: REGISTRY_FILINGS[59]!.date });
  });

  it("quick check after recording: replays two pages and confirms the marked rows", async () => {
    const check = await checkRecording(openRecordingFolder(join(dir, "recording")).recording());
    expect(check.ok).toBe(true);
    expect(check.pages).toBe(2);
    expect(check.capped).toBe(true);
    expect(describeCheck(check).join("\n")).toMatch(/50\+ records from 2 pages[\s\S]*✓ your 2 marked rows match/);
  });
});
