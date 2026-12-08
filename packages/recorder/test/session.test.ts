import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FILINGS, startFixtureSite, type FixtureSite } from "@webcrawler/fixture-site";
import { openRecordingFolder, type Recording } from "@webcrawler/recordings";
import { startRecording } from "../src/index.js";
import { driveFixtureRecording } from "./drive.js";

let site: FixtureSite;
let dir: string;
let recording: Recording;

beforeAll(async () => {
  site = await startFixtureSite();
  dir = mkdtempSync(join(tmpdir(), "wc-rec-"));
  const session = await startRecording({ url: `${site.url}/markets`, outDir: dir, headless: true, openToolbarForTests: true, schema: "filings" });
  await driveFixtureRecording(session.page);
  ({ recording } = await session.finished);
});
afterAll(async () => {
  await site.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("recording session on the fixture site", () => {
  it("writes a valid Recording with HAR, trace, snapshots and screenshots", () => {
    expect(openRecordingFolder(dir).recording()).toEqual(recording);
    expect(recording.status).toBe("finished");
    for (const f of ["network.har", "trace.zip", "snapshots/0001.html", "snapshots/0002.html", "screenshots/0002.png"]) {
      expect(existsSync(join(dir, f)), f).toBe(true);
    }
  });

  it("records navigate + tile click, with the navigation attributed to the click", () => {
    expect(recording.actions.map((a) => a.step.type)).toEqual(["navigate", "click"]);
    const click = recording.actions[1]!.step;
    if (click.type !== "click") throw new Error("expected click");
    expect(click.selectors[0]).toEqual(['[data-testid="filings-tile"]']);
    expect(click.selectors.map((s) => s[0])).toContain('aria/Company filings[role="link"]');
    expect(click.fingerprint).toMatchObject({ tag: "a", text: "Company filings" });
    expect(click.assertedEvents?.[0]?.url).toBe(`${site.url}/filings`);
  });

  it("generalizes the two marked items into a list selector", () => {
    const list = recording.annotations.list!;
    expect(list.count).toBe(10);
    expect(list.itemSelectors[0]![0]).toMatch(/li/);
  });

  it("captures fields with item-relative selectors and golden values for both items", () => {
    const byField = Object.fromEntries(recording.annotations.fields.map((f) => [f.field, f]));
    expect(Object.keys(byField).sort()).toEqual(
      ["company_name", "document_url", "extra_info.category", "filing_date", "filing_id", "title"].sort(),
    );
    expect(byField.filing_id!.relativeSelectors).toEqual([]); // the item element itself
    expect(byField.title!.relativeSelectors![0]).toEqual(["a.title"]);
    const [a, b] = [FILINGS[0]!, FILINGS[1]!];
    expect(recording.golden).toEqual([
      { title: a.name, document_url: a.file, filing_date: a.date, company_name: a.issuer, "extra_info.category": a.category, filing_id: a.id },
      { title: b.name, document_url: b.file, filing_date: b.date, company_name: b.issuer, "extra_info.category": b.category, filing_id: b.id },
    ]);
  });

  it("records the next-page control and dedupe key", () => {
    expect(recording.annotations.nextPage?.selectors.map((s) => s[0])).toContain('aria/Next page[role="link"]');
    expect(recording.annotations.dedupeKey).toBe("filing_id");
  });
});
