import { mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { startFixtureSite, type FixtureSite } from "@webcrawler/fixture-site";
import type { Recording } from "@webcrawler/recordings";
import { startRecording } from "../src/index.js";

let site: FixtureSite;
const dirs: string[] = [];
const saved = { ...process.env };

beforeAll(async () => {
  site = await startFixtureSite({ tileDelayMs: 0 });
});
afterEach(() => {
  process.env = { ...saved };
});
afterAll(async () => {
  await site.close();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

/** Records the start page plus three clicks on the heading, under the given settings. */
async function recordWith(env: Record<string, string>): Promise<{ dir: string; recording: Recording }> {
  Object.assign(process.env, env);
  const dir = mkdtempSync(join(tmpdir(), "wc-limits-"));
  dirs.push(dir);
  const session = await startRecording({ url: `${site.url}/markets`, outDir: dir, headless: true });
  for (let i = 0; i < 3; i++) await session.page.locator("h1").click();
  await expect.poll(async () => (await session.current()).actions.length).toBe(4);
  const { recording } = await session.stop();
  return { dir, recording };
}

const snapshotFiles = (dir: string) => readdirSync(join(dir, "snapshots"));

describe("snapshot limits", () => {
  it("skips a snapshot over WEBCRAWLER_SNAPSHOT_MAX_MB, keeps the action and notes why", async () => {
    const { dir, recording } = await recordWith({ WEBCRAWLER_SNAPSHOT_MAX_MB: "0.0001" });
    expect(recording.actions.map((a) => a.step.type)).toEqual(["navigate", "click", "click", "click"]);
    for (const a of recording.actions) {
      expect(a.snapshot).toBeUndefined();
      expect(a.note).toMatch(/^Page snapshot skipped: [\d.]+ MB is over WEBCRAWLER_SNAPSHOT_MAX_MB \(0\.0001 MB\)$/);
    }
    expect(snapshotFiles(dir)).toEqual([]);
  });

  it("skips snapshots once the Recording's total would pass WEBCRAWLER_RECORDING_SNAPSHOTS_MAX_MB", async () => {
    const limitMb = 0.004;
    const { dir, recording } = await recordWith({ WEBCRAWLER_RECORDING_SNAPSHOTS_MAX_MB: String(limitMb) });
    expect(recording.actions).toHaveLength(4);
    const kept = recording.actions.filter((a) => a.snapshot);
    const skipped = recording.actions.filter((a) => !a.snapshot);
    expect(kept.length).toBeGreaterThan(0);
    expect(skipped.length).toBeGreaterThan(0);
    expect(recording.actions.indexOf(kept[0]!)).toBe(0); // the first fits; later ones push the total over
    for (const a of kept) expect(a.note).toBeUndefined();
    for (const a of skipped) expect(a.note).toBe("Page snapshot skipped: this Recording's snapshots reached WEBCRAWLER_RECORDING_SNAPSHOTS_MAX_MB (0.004 MB)");
    const total = snapshotFiles(dir).reduce((n, f) => n + statSync(join(dir, "snapshots", f)).size, 0);
    expect(total).toBeLessThanOrEqual(limitMb * 1024 * 1024);
  });

  it("keeps every snapshot under the defaults", async () => {
    const { recording } = await recordWith({});
    expect(recording.actions.every((a) => a.snapshot && !a.note)).toBe(true);
  });

  it("refuses to start with an invalid limit, naming it", async () => {
    process.env.WEBCRAWLER_RECORDING_SNAPSHOTS_MAX_MB = "-5";
    const dir = mkdtempSync(join(tmpdir(), "wc-limits-"));
    dirs.push(dir);
    await expect(startRecording({ url: `${site.url}/markets`, outDir: dir, headless: true })).rejects.toThrow(
      'WEBCRAWLER_RECORDING_SNAPSHOTS_MAX_MB must be a number of megabytes above 0, such as 2; got "-5"',
    );
  });
});
