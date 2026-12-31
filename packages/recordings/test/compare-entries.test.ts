/**
 * Which entries on a page are the marked ones, when others hold the same values, and stopping the work of both tools. The
 * Recordings are made on a page with one list, and the later visit finds another one above it.
 */
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HIDDEN_COPIES, startFixtureSite, type FixtureSite } from "@webcrawler/fixture-site";
import { startRecording } from "@webcrawler/recorder";
import { driveAnnouncementCardsRecording, type AnnouncementField } from "../../recorder/test/drive.js";
import { checkProposal, compareEntries, compileRecording, createRecordingFolder, openRecordingFolder, type RecordingFolder } from "../src/index.js";

let site: FixtureSite;
let root: string;
let byTitle: RecordingFolder;
let byLink: RecordingFolder;
let copies = 0;

beforeAll(async () => {
  site = await startFixtureSite();
  root = mkdtempSync(join(tmpdir(), "wc-compare-entries-"));
  byTitle = await record("title");
  byLink = await record("link", { key: "link", target: "li:first-child a", attribute: "href" });
});
afterAll(async () => {
  await site.close();
  rmSync(root, { recursive: true, force: true });
});

async function record(source: string, field?: AnnouncementField): Promise<RecordingFolder> {
  const url = `${site.url}/notice-copies`;
  const folder = createRecordingFolder(root, { url, source, schema: "custom" });
  const session = await startRecording({ url, outDir: folder.dir, headless: true, openToolbarForTests: true, schema: "custom" });
  await driveAnnouncementCardsRecording(session, field);
  await session.finished;
  const compiled = compileRecording(folder);
  if (!compiled.ok) throw new Error(compiled.error);
  return folder;
}

/** A copy whose Workflow opens the page with these parameters. */
function revisiting(recorded: RecordingFolder, query: string): RecordingFolder {
  copies += 1;
  const dir = join(root, `copy-${copies}`);
  cpSync(recorded.dir, dir, { recursive: true });
  const folder = openRecordingFolder(dir);
  folder.saveWorkflow(JSON.parse(JSON.stringify(folder.workflow()).replaceAll("/notice-copies", `/notice-copies${query}`)));
  return folder;
}

/** What the marks fit, and the ids of the lists shown for them. */
async function whereMarksFit(folder: RecordingFolder): Promise<{ fits: number; hasRecordedText: boolean; lists: (string | undefined)[] }> {
  const comparison = await compareEntries(folder);
  if (comparison.status !== "found") throw new Error(`the marked entries: ${comparison.status}`);
  const { fits, hasRecordedText, places } = comparison.markup.list!;
  return { fits, hasRecordedText, lists: places.map((place) => /id="(\w+)"/.exec(place.around.tags.at(-1)!.tag)?.[1]) };
}

describe("another list with the marked values", () => {
  it("is told apart by what the Recording knows about the entries", async () => {
    expect(await whereMarksFit(revisiting(byTitle, "?above=popular"))).toEqual({ fits: 1, hasRecordedText: true, lists: ["all"] });
  });

  it("is not taken for the List that arrives after it", async () => {
    expect(await whereMarksFit(revisiting(byTitle, "?above=popular&late=1"))).toEqual({ fits: 1, hasRecordedText: true, lists: ["all"] });
  });

  it("is shown as well when nothing tells them apart", async () => {
    expect(await whereMarksFit(revisiting(byTitle, "?above=same"))).toEqual({ fits: 2, hasRecordedText: true, lists: ["above", "all"] });
  });

  it.each(HIDDEN_COPIES)("does not count when nobody can see it: %s", async (hiding) => {
    for (const recorded of [byTitle, byLink]) {
      expect(await whereMarksFit(revisiting(recorded, `?above=${hiding}`))).toEqual({ fits: 1, hasRecordedText: true, lists: ["all"] });
    }
  });
});

/**
 * A browser that is starting is let start, then closed: up to 9 s while other test files keep the computer busy. The 30 s
 * that a search for something missing goes on is far longer.
 */
const PROMPT_MS = 15_000;
const PROPOSAL = { list: "#all > li", fields: [{ name: "subject", selector: "h3" }] };

describe("stopping", () => {
  it("ends the search for the marked entries", async () => {
    const folder = revisiting(byTitle, "");
    const recording = folder.recording();
    folder.saveRecording({ ...recording, golden: recording.golden.map(() => ({ subject: "Withdrawn" })) });
    const stop = new AbortController();
    const comparing = compareEntries(folder, { signal: stop.signal });
    await new Promise((resolve) => setTimeout(resolve, 8000)); // by then it is searching
    const stoppedAt = Date.now();
    stop.abort();
    expect(await comparing).toEqual({ status: "visit-failed", error: "It was stopped." });
    expect(Date.now() - stoppedAt).toBeLessThan(PROMPT_MS);
  });

  // Not later: on a fast computer the whole check is over within a second.
  it.each([0, 300])("ends the check of the selectors' syntax, %i ms after it began, and starts no Replay", async (delay) => {
    const folder = revisiting(byTitle, "");
    const stop = new AbortController();
    const reported: string[] = [];
    const checking = checkProposal(folder, PROPOSAL, { signal: stop.signal, onEvent: (e) => void (stop.signal.aborted && reported.push(e.type)) });
    await new Promise((resolve) => setTimeout(resolve, delay));
    const stoppedAt = Date.now();
    stop.abort();
    expect(await checking).toEqual({ status: "replay-failed", error: "It was stopped." });
    expect(Date.now() - stoppedAt).toBeLessThan(PROMPT_MS);
    expect(reported).toEqual([]);
    expect(folder.proposal()).toBeUndefined();
  });

  it("ends the Replay while it waits for a List that is not there", async () => {
    const folder = revisiting(byTitle, "");
    const stop = new AbortController();
    let stoppedAt = 0;
    const onEvent = (e: { type: string; stepType?: string }) => {
      if (e.type !== "step" || e.stepType !== "navigate") return;
      setTimeout(() => {
        stoppedAt = Date.now();
        stop.abort();
      }, 500);
    };
    const outcome = await checkProposal(folder, { ...PROPOSAL, list: "#gone > li" }, { signal: stop.signal, onEvent });
    expect(outcome).toEqual({ status: "replay-failed", error: "It was stopped." });
    expect(Date.now() - stoppedAt).toBeLessThan(PROMPT_MS);
  });
});
