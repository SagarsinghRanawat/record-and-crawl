/**
 * The Unattended test compiles a Recording once: the Workflow it runs is the Workflow it keeps, and later Replays of
 * the folder use that kept Workflow instead of compiling again. The compiler is wrapped only to count its calls.
 */
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@webcrawler/compiler", async (importOriginal) => {
  const real = await importOriginal<typeof import("@webcrawler/compiler")>();
  return { ...real, compileDraft: vi.fn(real.compileDraft) };
});

import { compileDraft } from "@webcrawler/compiler";
import { startFixtureSite, type FixtureSite } from "@webcrawler/fixture-site";
import { startRecording } from "@webcrawler/recorder";
import { driveFixtureRecording } from "../../recorder/test/drive.js";
import { createRecordingFolder, openRecordingFolder, replayRecording, runUnattendedTest, type RecordingFolder } from "../src/index.js";

let site: FixtureSite;
let root: string;
let recorded: RecordingFolder;

beforeAll(async () => {
  site = await startFixtureSite();
  root = mkdtempSync(join(tmpdir(), "wc-compiles-once-"));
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

describe("compiling", () => {
  it("happens once for the Unattended test, and not again for a later Replay", async () => {
    const dir = join(root, "copy");
    cpSync(recorded.dir, dir, { recursive: true });
    const folder = openRecordingFolder(dir);
    vi.mocked(compileDraft).mockClear();

    const test = await runUnattendedTest(folder, { headless: true });
    expect(test.ok).toBe(true);
    expect(compileDraft).toHaveBeenCalledTimes(1);
    expect(folder.workflow()).toEqual(test.workflow);

    const replay = await replayRecording(folder, { maxItems: 3 });
    expect(replay.ok).toBe(true);
    expect(replay.workflow).toEqual(test.workflow);
    expect(compileDraft).toHaveBeenCalledTimes(1);
  });
});
