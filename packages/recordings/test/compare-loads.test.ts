/**
 * The first Replay after a Recording is a second load of the website in a fresh session. What it shows to have changed
 * (a generated id or class) leaves the Workflow, whether a person or an agent made the Recording: the `record` command
 * runs the Unattended test, a chat agent the Watch replay.
 */
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ANNOUNCEMENTS, startFixtureSite, type FixtureSite } from "@webcrawler/fixture-site";
import { startRecording } from "@webcrawler/recorder";
import { driveAnnouncementsRecording } from "../../recorder/test/drive.js";
import { createRecordingFolder, openRecordingFolder, replayRecording, runUnattendedTest, type RecordingFolder } from "../src/index.js";

const FIRST_ID = "tab-kqzvbnwtrxp"; // what the Practice site gives the first session

let site: FixtureSite;
let root: string;

beforeEach(async () => {
  site = await startFixtureSite();
  root = mkdtempSync(join(tmpdir(), "wc-compare-loads-"));
});
afterEach(async () => {
  await site.close();
  rmSync(root, { recursive: true, force: true });
});

async function record(path: string): Promise<RecordingFolder> {
  const url = `${site.url}${path}`;
  const folder = createRecordingFolder(root, { url, schema: "custom" });
  const session = await startRecording({ url, outDir: folder.dir, headless: true, openToolbarForTests: true, schema: "custom" });
  await driveAnnouncementsRecording(session);
  await session.finished;
  expect(JSON.stringify(folder.recording().annotations.list?.itemSelectors)).toContain(FIRST_ID);
  return folder;
}

const workflowText = (folder: RecordingFolder) => JSON.stringify(folder.workflow()?.strategies);
const subjects = ANNOUNCEMENTS.map((entry) => entry.subject);

describe("an id that changes for every new session", () => {
  it("leaves the Workflow in the first Replay, after a person's Recording and after an agent's", async () => {
    const byPerson = await record("/announcements");
    const agentDir = join(root, "by-agent");
    cpSync(byPerson.dir, agentDir, { recursive: true });
    const byAgent = openRecordingFolder(agentDir);

    const tested = await runUnattendedTest(byPerson);
    const watched = await replayRecording(byAgent, { watch: true, headless: true });

    for (const [folder, summary] of [[byPerson, tested], [byAgent, watched]] as const) {
      expect(summary.items.map((item) => item.subject)).toEqual(subjects);
      expect(workflowText(folder)).not.toContain(FIRST_ID);
      expect(summary.workflow).toEqual(folder.workflow());
    }
    const again = await replayRecording(byAgent);
    expect(again.items.map((item) => item.subject)).toEqual(subjects);
  });

  it("stays while the Items do not match the marked values, because the List found may be another one", async () => {
    const folder = await record("/announcements");
    const recording = folder.recording();
    folder.saveRecording({ ...recording, golden: recording.golden.map((item) => ({ ...item, subject: "Another subject" })) });

    const summary = await replayRecording(folder);

    expect(summary.ok).toBe(false);
    expect(workflowText(folder)).toContain(FIRST_ID);
  });

  it("stays when the Workflow is edited while its Replay runs, so the edit is not lost", async () => {
    const folder = await record("/announcements");
    const edit = () => void folder.saveWorkflow({ ...folder.workflow()!, title: "Edited meanwhile" });

    const summary = await replayRecording(folder, { onEvent: edit });

    expect(summary.ok).toBe(true);
    expect(summary.staleSelectors).not.toEqual([]);
    expect(folder.workflow()?.title).toBe("Edited meanwhile");
    expect(workflowText(folder)).toContain(FIRST_ID);
  });
});

describe("an id that changes only later, because the first sessions got the same copy of the page", () => {
  it("does not stop a later Replay, which leaves the approved Workflow as the person approved it", async () => {
    const folder = await record("/announcements?shared=2");
    await replayRecording(folder); // the second session: the same ids as in the Recording
    expect(workflowText(folder)).toContain(FIRST_ID);
    const approved = folder.workflow()!;
    folder.saveApproval(approved);

    const later = await replayRecording(folder); // the third session: other ids

    expect(later.ok).toBe(true);
    expect(later.items.map((item) => item.subject)).toEqual(subjects);
    expect(folder.workflow()).toEqual(approved);
    expect(folder.isApproved()).toBe(true);
  });
});
