/**
 * Replay a Recording, through the package's interface: a real Recording made on the Practice site, then its Unattended
 * test and a full Replay, each returning one plain-English summary.
 */
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FILINGS, REGISTRY_COMPANY, startFixtureSite, type FixtureSite } from "@webcrawler/fixture-site";
import { startRecording } from "@webcrawler/recorder";
import { driveFixtureRecording, driveRegistryRecording } from "../../recorder/test/drive.js";
import { NO_ITEMS_WARNING } from "@webcrawler/executor";
import {
  createRecordingFolder,
  describeReplay,
  openRecordingFolder,
  PLACEHOLDER_MARKET,
  replayRecording,
  runUnattendedTest,
  type RecordingFolder,
} from "../src/index.js";

let site: FixtureSite;
let root: string;
let recorded: RecordingFolder;

beforeAll(async () => {
  site = await startFixtureSite();
  root = mkdtempSync(join(tmpdir(), "wc-replay-"));
  const url = `${site.url}/markets`;
  recorded = createRecordingFolder(root, { url, market: "gb", source: "Practice Site", schema: "filings" });
  const session = await startRecording({ url, outDir: recorded.dir, headless: true, openToolbarForTests: true, schema: "filings" });
  await driveFixtureRecording(session.page);
  await session.finished;
});
afterAll(async () => {
  await site.close();
  rmSync(root, { recursive: true, force: true });
});

/** A fresh copy of the recorded folder, so each test starts from the Recording alone. */
function fresh(name: string): RecordingFolder {
  const dir = join(root, name);
  cpSync(recorded.dir, dir, { recursive: true });
  return openRecordingFolder(dir);
}

const HIDDEN = { headless: true };
const TAIL = "A hidden Replay (Replay all, scheduled Replays) may still be refused by sites that block hidden browsers: try Replay all once, and use Watch replay if it fails.";
const VISIBLE_NOTE = `Ran in a visible browser window. ${TAIL}`;
const HIDDEN_NOTE = `Ran in a hidden browser. ${TAIL}`;

describe("the Unattended test", () => {
  it("compiles the Workflow once, with the real market and source, and keeps it with its result", async () => {
    const folder = fresh("unattended");
    const summary = await runUnattendedTest(folder, HIDDEN);

    expect(summary.ok).toBe(true);
    expect(summary.items).toHaveLength(20);
    expect(summary.pages).toBe(2);
    expect(summary.capped).toBe(true);
    expect(summary.endedText).toBe("Stopped at the 20-Item limit; there may be more.");
    expect(summary.comparison).toMatchObject({ ok: true, checked: 2 });

    expect(folder.workflow()).toMatchObject({ source: { country: "GB", name: "Practice Site" } });
    expect(summary.workflow).toEqual(folder.workflow());
    expect(folder.unattendedTest()).toEqual({ ok: true, records: 20, pages: 2, capped: true, warnings: summary.warnings });
    expect(folder.items()).toEqual(summary.items);
    expect(folder.items()[0]).toMatchObject({ filing_id: FILINGS[0]!.id });

    expect(describeReplay(summary)).toEqual([
      expect.stringMatching(/^20\+ Items from 2 pages in \d+\.\d s$/),
      "Ended: Stopped at the 20-Item limit; there may be more.",
      "✓ your 2 marked Items match",
      ...summary.warnings.map((w) => `warning: ${w}`),
      HIDDEN_NOTE,
    ]);
  });

  it("always ends with the note that a hidden Replay may still be refused, whether it passed or failed", async () => {
    const folder = fresh("unattended-note");
    const test = await runUnattendedTest(folder, { ...HIDDEN, maxItems: 1 });
    expect(describeReplay(test).at(-1)).toBe(HIDDEN_NOTE);
    // The words a person sees after a test in a visible window, passed or failed.
    expect(describeReplay({ ...test, visibleWindow: true }).at(-1)).toBe(VISIBLE_NOTE);
    expect(describeReplay({ ...test, ok: false, error: "No.", visibleWindow: true }).at(-1)).toBe(VISIBLE_NOTE);
    // A full Replay says nothing about it.
    expect(describeReplay({ ...test, visibleWindow: undefined })).not.toContain(VISIBLE_NOTE);
  });
});

describe("a full Replay", () => {
  it("runs the Workflow the Unattended test kept, to the last page, and words the comparison the same way", async () => {
    const folder = fresh("replay");
    const test = await runUnattendedTest(folder, HIDDEN);
    // Not compiled again: an edit to the kept Workflow is what replays.
    folder.saveWorkflow({ ...folder.workflow()!, title: "Edited by hand" });

    const summary = await replayRecording(folder);

    expect(summary.ok).toBe(true);
    expect(summary.workflow?.title).toBe("Edited by hand");
    expect(summary.items.map((i) => i.filing_id)).toEqual(FILINGS.map((f) => f.id));
    expect(summary.pages).toBe(3);
    expect(summary.capped).toBe(false);
    expect(summary.endReason).toBe("last-page");
    expect(summary.endedText).toMatch(/^Reached the last page \(.+\)\.$/);
    expect(summary.warnings).toEqual([]);

    expect(folder.replay()).toMatchObject({ records: 25, pages: 3, ended: summary.endedText, warnings: [], goldenOk: true });
    expect(folder.items()).toEqual(summary.items);

    const lines = describeReplay(summary);
    expect(lines).toEqual([expect.stringMatching(/^25 Items from 3 pages in \d+\.\d s$/), `Ended: ${summary.endedText}`, "✓ your 2 marked Items match"]);
    expect(describeReplay(test)).toContain("✓ your 2 marked Items match");
  });

  it("compiles the Workflow first when the folder has none, as folders the CLI made before did", async () => {
    const folder = fresh("replay-uncompiled");
    rmSync(join(folder.dir, "meta.json"));
    expect(folder.workflow()).toBeUndefined();

    const summary = await replayRecording(folder, { maxItems: 5 });

    expect(summary.ok).toBe(true);
    expect(folder.workflow()).toMatchObject({ source: { country: PLACEHOLDER_MARKET, name: "127.0.0.1" } });
    expect(summary.endedText).toBe("Stopped at the 5-Item limit; there may be more.");
  });

  it("finishes with the No items extracted warning when the List is empty", async () => {
    const folder = fresh("replay-empty");
    await runUnattendedTest(folder, HIDDEN);
    // The site changed: the List's items are gone.
    // A short wait for the missing items keeps the test quick.
    const workflow = JSON.stringify({ ...folder.workflow(), timeout: 1000 }, (key, value: unknown) => (key === "itemSelectors" ? [["li.gone"]] : value));
    expect(workflow).toContain("li.gone");
    folder.saveWorkflow(JSON.parse(workflow));

    const summary = await replayRecording(folder);

    expect(summary.items).toEqual([]);
    expect(summary.endReason).toBe("last-page");
    expect(summary.warnings).toEqual([NO_ITEMS_WARNING]);
    expect(summary.comparison).toBeUndefined();
    expect(describeReplay(summary)).toContain(`warning: ${NO_ITEMS_WARNING}`);
    expect(folder.replay()).toMatchObject({ records: 0, warnings: [NO_ITEMS_WARNING] });
  });
});

describe("the Unattended test on a registry table recorded with a real user's mistakes", () => {
  it("replays two pages and confirms the marked rows", async () => {
    const url = `${site.url}/registry/company/${REGISTRY_COMPANY}/filing-history`;
    const folder = createRecordingFolder(root, { url, source: "Registry", schema: "filings" });
    const session = await startRecording({ url, outDir: folder.dir, headless: true, openToolbarForTests: true, schema: "filings" });
    await driveRegistryRecording(session.page);
    await session.finished;

    const summary = await runUnattendedTest(folder, HIDDEN);

    expect(summary.ok).toBe(true);
    expect(summary.pages).toBe(2);
    expect(summary.capped).toBe(true);
    expect(describeReplay(summary).join("\n")).toMatch(/^50\+ Items from 2 pages[\s\S]*✓ your 2 marked Items match/);
  });
});
