/**
 * Phase 3 exit test: record the fixture site like a user (incl. toolbar annotation) → compile a draft → replay it →
 * every record extracted, and the recorded examples (golden values) match.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FILINGS, startFixtureSite, type FixtureSite } from "@webcrawler/fixture-site";
import { startRecording } from "@webcrawler/recorder";
import { driveFixtureRecording } from "../../recorder/test/drive.js";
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
  dir = mkdtempSync(join(tmpdir(), "wc-e2e-"));
  const session = await startRecording({ url: `${site.url}/markets`, outDir: join(dir, "recording"), headless: true, openToolbarForTests: true, schema: "filings" });
  await driveFixtureRecording(session.page);
  await session.finished;
});
afterAll(async () => {
  await site.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("record → compile → replay", () => {
  it("compiles the recording into a valid draft flow", async () => {
    const c = capture();
    const code = await main(["compile", join(dir, "recording"), "--country", "GB", "--source-name", "Fixture Exchange", "--out", join(dir, "flow.json")], c.io);
    expect(c.text()).toContain("Valid draft flow written");
    expect(code).toBe(0);
  });

  it("replays the draft, extracts all filings and matches the golden values", async () => {
    const c = capture();
    const code = await main(["replay", join(dir, "flow.json"), "--golden", join(dir, "recording"), "--out", join(dir, "records.json")], c.io);
    expect(c.text()).toContain(`${FILINGS.length} records`);
    expect(c.text()).toContain("Golden check: ✓ all 2 recorded examples match");
    expect(code).toBe(0);
    const records = JSON.parse(readFileSync(join(dir, "records.json"), "utf8")) as Record<string, string>[];
    expect(records.map((r) => r.filing_id)).toEqual(FILINGS.map((f) => f.id));
    expect(records[24]).toMatchObject({ company_name: FILINGS[24]!.issuer, "extra_info.category": FILINGS[24]!.category });
  });

  it("prints usage for unknown commands", async () => {
    const c = capture();
    expect(await main(["nope"], c.io)).toBe(2);
    expect(c.text()).toContain("Usage:");
  });
});
