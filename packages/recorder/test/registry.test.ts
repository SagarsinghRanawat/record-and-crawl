/**
 * Regression test for the first real-site recording (Companies House filing history, 2026-12-08), using the
 * registry-style fixture page and the same user mistakes.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { REGISTRY_COMPANY, REGISTRY_FILINGS, registryDocumentPath, startFixtureSite, type FixtureSite } from "@webcrawler/fixture-site";
import type { Recording } from "@webcrawler/recordings";
import { startRecording } from "../src/index.js";
import { driveRegistryRecording } from "./drive.js";

let site: FixtureSite;
let dir: string;
let recording: Recording;

beforeAll(async () => {
  site = await startFixtureSite();
  dir = mkdtempSync(join(tmpdir(), "wc-reg-"));
  const session = await startRecording({ url: `${site.url}/registry/company/${REGISTRY_COMPANY}/filing-history`, outDir: dir, headless: true, openToolbarForTests: true, schema: "filings" });
  await driveRegistryRecording(session.page);
  ({ recording } = await session.finished);
});
afterAll(async () => {
  await site.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("registry table recording (real-site regression)", () => {
  it("treats two cells of one row as that row, and the list as the data rows (header excluded)", () => {
    const list = recording.annotations.list!;
    expect(list.count).toBe(25);
    expect(list.itemSelectors[0]![0]).toMatch(/tr:has\(> td\)/);
  });

  it("turns a document_url marked on the cell into the link's href", () => {
    const doc = recording.annotations.fields.find((f) => f.field === "document_url")!;
    expect(doc.attribute).toBe("href");
    expect(doc.rawValue).toBe(registryDocumentPath(REGISTRY_FILINGS[0]!));
    expect(doc.inItem).toBe(true);
    expect(doc.relativeSelectors?.[0]?.[0]).toMatch(/^a/);
    expect(doc.otherItemRawValue).toBe(registryDocumentPath(REGISTRY_FILINGS[1]!));
  });

  it("uses field cells relative to the row", () => {
    const date = recording.annotations.fields.find((f) => f.field === "filing_date")!;
    expect(date.inItem).toBe(true);
    expect(date.relativeSelectors?.length).toBeGreaterThan(0);
    expect(recording.golden[0]).toMatchObject({ filing_date: REGISTRY_FILINGS[0]!.displayDate });
    expect(recording.golden[1]).toMatchObject({ filing_date: REGISTRY_FILINGS[1]!.displayDate });
  });

  it("refuses a page number as the next-page control and stores the Next link itself", () => {
    const next = recording.annotations.nextPage!;
    expect(next.fingerprint.tag).toBe("a");
    expect(next.selectors.map((s) => s[0])).toContain("#next-page");
  });

  it("defaults the dedupe key to document_url once it is marked", () => {
    expect(recording.annotations.dedupeKey).toBe("document_url");
  });

  it("flags the stray clicks as non-interactive", () => {
    const clicks = recording.actions.filter((a) => a.step.type === "click");
    expect(clicks).toHaveLength(2);
    expect(clicks.every((c) => c.step.type === "click" && c.step.interactive === false)).toBe(true);
  });
});
