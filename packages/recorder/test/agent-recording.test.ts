/**
 * The rules made for tables (a Field's column, a table's column headers) serve Recordings that no agent makes. An agent
 * chooses its selectors afterwards (ADR 0006), so its Recording has none of them. Both on the same page.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { ANNOUNCEMENTS, announcementPath, startFixtureSite, type FixtureSite } from "@webcrawler/fixture-site";
import { createRecordingFolder, type Recording } from "@webcrawler/recordings";
import { startRecording, type AgentMark, type RecordingSession } from "../src/index.js";
import { driveAnnouncementsRecording } from "./drive.js";

let site: FixtureSite;
let root: string;

beforeAll(async () => {
  site = await startFixtureSite();
  root = mkdtempSync(join(tmpdir(), "wc-agent-recording-"));
});
afterAll(async () => {
  await site.close();
  rmSync(root, { recursive: true, force: true });
});

async function record(source: string, drive: (session: RecordingSession) => Promise<unknown>, agent?: { asked: string; maxItems: number }): Promise<Recording> {
  const url = `${site.url}/announcements`;
  const folder = createRecordingFolder(root, { url, source, schema: "custom", ...(agent && { agent }) });
  const session = await startRecording({ url, outDir: folder.dir, headless: true, openToolbarForTests: true, schema: "custom" });
  await drive(session);
  return (await session.finished).recording;
}

/** Marks the List by two rows, counted from 1, and Fields in the first of them. */
const markAsAgent = (rows: readonly [number, number], fields: Readonly<Record<string, string>>) => async (session: RecordingSession) => {
  const cell = (row: number, inRow: string) => `.active[role="tabpanel"] tr:nth-child(${row + 1}) ${inRow}`; // after the header row
  const marks: AgentMark[] = [
    { kind: "list", targets: [cell(rows[0], "td:nth-child(2)"), cell(rows[1], "td:nth-child(2)")] },
    ...Object.entries(fields).map(([field, inRow]): AgentMark => ({ kind: "field", field, target: cell(rows[0], inRow) })),
  ];
  for (const mark of marks) expect(await session.mark(mark)).toMatchObject({ ok: true });
  await session.finish();
};

const AGENT = { asked: "the announcements", maxItems: 100 };
const listSelectors = ({ annotations }: Recording) => annotations.list!.itemSelectors.flat();
const subjectSelectors = ({ annotations }: Recording) => annotations.fields.find(({ field }) => field === "subject")!.relativeSelectors!.flat();

it("uses the table rules in a Recording made with the toolbar, and not in one an agent makes", async () => {
  const byPerson = await record("person", driveAnnouncementsRecording);
  const byAgent = await record("agent", markAsAgent([1, 2], { subject: "span[data-teams]" }), AGENT);

  expect(listSelectors(byPerson).at(-1)).toContain('th[normalize-space()="Subject"]');
  expect(subjectSelectors(byPerson)).toEqual(["td:nth-of-type(1)"]);

  expect(listSelectors(byAgent).join("\n")).not.toContain("normalize-space");
  expect(subjectSelectors(byAgent)).not.toContain("td:nth-of-type(1)");
  // Lifting a marked cell to its row, without the header row, is for both.
  for (const { annotations } of [byPerson, byAgent]) expect(annotations.list!.count).toBe(ANNOUNCEMENTS.length);
});

it("saves for the second entry of an agent's Recording only values that are surely the marked ones", async () => {
  // The fourth row has another link before its attachment, and its subject is marked up differently.
  const recording = await record("rows-3-and-4", markAsAgent([3, 4], { subject: "p", date: "td:nth-child(2)", attachment: "a" }), AGENT);

  const [third, fourth] = [ANNOUNCEMENTS[2]!, ANNOUNCEMENTS[3]!];
  expect(recording.golden).toEqual([
    { subject: third.subject, date: third.date, attachment: announcementPath(third.file!) },
    { subject: fourth.subject, date: fourth.date },
  ]);
});
