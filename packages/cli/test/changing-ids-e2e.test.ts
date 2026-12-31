/**
 * nseindia.in's announcements (2026-12-24): the table sits in a tab whose id is generated anew on every load, only its
 * newest rows wrap their values in extra elements, and it is long. The Replay found no List; it would then have left
 * most subjects empty, and been so slow that the browser tab crashed. Recorded with the real toolbar on the Practice
 * site, compiled, and replayed.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { compileDraft } from "@webcrawler/compiler";
import type { Workflow } from "@webcrawler/dsl";
import { replayWorkflow, type ReplayResult } from "@webcrawler/executor";
import { ANNOUNCEMENTS, announcementPath, startFixtureSite, type FixtureSite } from "@webcrawler/fixture-site";
import { startRecording } from "@webcrawler/recorder";
import { ANNOUNCEMENT_FIELDS, driveAnnouncementCardsRecording, driveAnnouncementsRecording } from "../../recorder/test/drive.js";

let site: FixtureSite;
let dir: string;

beforeAll(async () => {
  site = await startFixtureSite();
  dir = mkdtempSync(join(tmpdir(), "wc-changing-ids-"));
});
afterAll(async () => {
  await site.close();
  rmSync(dir, { recursive: true, force: true });
});

async function recordAndReplay(path: string, drive = driveAnnouncementsRecording): Promise<ReplayResult> {
  const outDir = mkdtempSync(join(dir, "recording-"));
  const session = await startRecording({ url: `${site.url}${path}`, outDir, headless: true, openToolbarForTests: true, schema: "custom" });
  await drive(session);
  const { recording } = await session.finished;
  const { workflow } = compileDraft(recording, { country: "GB", sourceName: "Practice site" });
  return replayWorkflow(workflow as unknown as Workflow);
}

describe("a table in a tab whose id changes on every load, with rows marked up differently", () => {
  it("replays every row of the marked tab, with every Field read from its own column", async () => {
    const { items } = await recordAndReplay("/announcements");

    const collected = items.map((item) => ANNOUNCEMENT_FIELDS.map(({ key }) => item[key]));
    expect(collected).toEqual(
      ANNOUNCEMENTS.map(({ subject, date, file, size }) => [subject, date, file ? `${site.url}${announcementPath(file)}` : null, size]),
    );
  });

  it("replays a table of hundreds of rows within the time limit of a test", async () => {
    const older = 250;
    const { items } = await recordAndReplay(`/announcements?older=${older}`);

    expect(items).toHaveLength(ANNOUNCEMENTS.length + older);
    expect(items.at(-1)?.subject).toBe(`Older notice ${older}`);
  });
});

describe("a List that is not a table, whose id changes on every load", () => {
  const subjects = ANNOUNCEMENTS.map(({ subject }) => subject);

  it("is found by its class, even with another list above it", async () => {
    const { items } = await recordAndReplay("/announcement-cards?class=stable", driveAnnouncementCardsRecording);
    expect(items.map((item) => item.subject)).toEqual(subjects);
  });

  it("is found by its position when its class changes too", async () => {
    const { items } = await recordAndReplay("/announcement-cards", driveAnnouncementCardsRecording);
    expect(items.map((item) => item.subject)).toEqual(subjects);
  });
});
