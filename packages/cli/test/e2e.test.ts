/**
 * Phase 3 exit test: record the fixture site like a user (incl. toolbar annotation) → compile a draft → replay it →
 * every record extracted, and the recorded examples (golden values) match.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FILINGS, startFixtureSite, type FixtureSite } from "@webcrawler/fixture-site";
import { NO_ITEMS_WARNING } from "@webcrawler/executor";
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
  it("compiles the recording into a valid draft Workflow", async () => {
    const c = capture();
    const code = await main(["compile", join(dir, "recording"), "--country", "GB", "--source-name", "Fixture Exchange", "--out", join(dir, "flow.json")], c.io);
    expect(c.text()).toContain("Valid draft Workflow written");
    expect(code).toBe(0);
  });

  it("replays the draft, extracts all filings and matches the golden values", async () => {
    const c = capture();
    const code = await main(["replay", join(dir, "flow.json"), "--golden", join(dir, "recording"), "--out", join(dir, "records.json")], c.io);
    expect(c.text()).toContain(`${FILINGS.length} Items from 3 pages`);
    expect(c.text()).toMatch(/Ended: Reached the last page \(.+\)\./);
    expect(c.text()).toContain("✓ your 2 marked Items match");
    expect(code).toBe(0);
    const records = JSON.parse(readFileSync(join(dir, "records.json"), "utf8")) as Record<string, string>[];
    expect(records.map((r) => r.filing_id)).toEqual(FILINGS.map((f) => f.id));
    expect(records[24]).toMatchObject({ company_name: FILINGS[24]!.issuer, "extra_info.category": FILINGS[24]!.category });
  });

  it("replays a Recording folder, saying why it ended and comparing with the marked values", async () => {
    const c = capture();
    const code = await main(["replay", join(dir, "recording"), "--max-records", "5"], c.io);
    expect(c.text()).toContain("5+ Items from 1 page");
    expect(c.text()).toContain("Ended: Stopped at the 5-Item limit; there may be more.");
    expect(c.text()).toContain("✓ your 2 marked Items match");
    expect(code).toBe(0);
  });

  it("accepts --max-items and --workflow-id beside the old --max-records and --flow-id", async () => {
    const c = capture();
    expect(await main(["replay", join(dir, "recording"), "--max-items", "5"], c.io)).toBe(0);
    expect(c.text()).toContain("Ended: Stopped at the 5-Item limit; there may be more.");
    for (const flag of ["--workflow-id", "--flow-id"]) {
      const out = join(dir, `id${flag}.json`);
      const k = capture();
      const code = await main(["compile", join(dir, "recording"), "--country", "GB", "--source-name", "Fixture Exchange", flag, "my-id", "--out", out], k.io);
      expect(code).toBe(0);
      expect((JSON.parse(readFileSync(out, "utf8")) as { flowId: string }).flowId).toBe("my-id");
    }
  });

  it("warns when a Replay finds no Items", async () => {
    // The site changed: the List's items are gone. A short wait keeps the test quick.
    const flow = readFileSync(join(dir, "flow.json"), "utf8");
    const gone = JSON.stringify({ ...JSON.parse(flow), timeout: 1000 }, (key, value: unknown) => (key === "itemSelectors" ? [["li.gone"]] : value));
    writeFileSync(join(dir, "gone.json"), gone);
    const c = capture();
    const code = await main(["replay", join(dir, "gone.json")], c.io);
    expect(c.text()).toMatch(/Ended: Reached the last page/);
    expect(c.text()).toContain(`warning: ${NO_ITEMS_WARNING}`);
    expect(code).toBe(1);
  });

  it("prints usage for unknown commands", async () => {
    const c = capture();
    expect(await main(["nope"], c.io)).toBe(2);
    expect(c.text()).toContain("Usage:");
  });
});
