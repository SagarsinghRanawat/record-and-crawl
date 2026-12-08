/** `compile` saves the Workflow through the Recording folder, so an invalid draft is reported and never written. */
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startFixtureSite, type FixtureSite } from "@webcrawler/fixture-site";
import { startRecording } from "@webcrawler/recorder";
import { openRecordingFolder } from "@webcrawler/recordings";
import { driveFixtureRecording } from "../../recorder/test/drive.js";
import { main, type Io } from "../src/index.js";

let site: FixtureSite;
let dir: string;
let recordingDir: string;

const capture = () => {
  const lines: string[] = [];
  const io: Io = { out: (l) => lines.push(l), err: (l) => lines.push(l) };
  return { io, text: () => lines.join("\n") };
};

beforeAll(async () => {
  site = await startFixtureSite();
  dir = mkdtempSync(join(tmpdir(), "wc-compile-"));
  recordingDir = join(dir, "recording");
  const session = await startRecording({ url: `${site.url}/markets`, outDir: recordingDir, headless: true, openToolbarForTests: true, schema: "filings" });
  await driveFixtureRecording(session.page);
  await session.finished;
});
afterAll(async () => {
  await site.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("compile", () => {
  it("does not save an invalid draft, and prints why", async () => {
    const out = join(dir, "invalid-copy.json");
    const c = capture();
    const code = await main(["compile", recordingDir, "--country", "not-a-market", "--source-name", "Practice", "--out", out], c.io);
    expect(code).toBe(1);
    expect(c.text()).toContain("NOT valid");
    expect(c.text()).not.toContain("Written anyway");
    expect(openRecordingFolder(recordingDir).workflow()).toBeUndefined();
    expect(existsSync(out)).toBe(false);
  });

  it("saves a valid draft as the Recording folder's Workflow", async () => {
    const c = capture();
    const code = await main(["compile", recordingDir, "--country", "GB", "--source-name", "Practice"], c.io);
    expect(code).toBe(0);
    expect(openRecordingFolder(recordingDir).workflow()?.source.country).toBe("GB");
  });
});
