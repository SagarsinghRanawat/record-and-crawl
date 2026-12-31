/** The chat tools on a Recording a person made with the toolbar: the agent chooses its selectors afterwards, by its id. */
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Workflow } from "@webcrawler/dsl";
import { ANNOUNCEMENTS, startFixtureSite, type FixtureSite } from "@webcrawler/fixture-site";
import { startRecording, type RecordingSession } from "@webcrawler/recorder";
import { compileRecording, createRecordingFolder, openRecordingFolder, type RecordingFolder } from "@webcrawler/recordings";
import { driveAnnouncementsRecording } from "../../recorder/test/drive.js";
import { openChat, type Chat } from "./chat.js";

vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });

const PROPOSAL = {
  list: ".tab-pane.active tr:has(> td)",
  fields: [
    { name: "subject", selector: "td:nth-of-type(1)" },
    { name: "announcement_date", selector: "td:nth-of-type(2)" },
    { name: "attachment_url", selector: "td:nth-of-type(3) a" },
    { name: "file_size", selector: "td:nth-of-type(4)" },
  ],
};

let site: FixtureSite;
let made: string;
/** Recorded once; each test works on its own copy. */
let marked: RecordingFolder;
let unmarked: RecordingFolder;
let root: string;
let chat: Chat;

/** Records as `npm run wc -- record` does: no agent, so no Item limit either. */
async function record(drive: (session: RecordingSession) => Promise<unknown>, source?: string): Promise<RecordingFolder> {
  const url = `${site.url}/announcements`;
  const folder = createRecordingFolder(made, { url, schema: "custom", source });
  const session = await startRecording({ url, outDir: folder.dir, headless: true, openToolbarForTests: true, schema: "custom" });
  await drive(session);
  await session.finished;
  return folder;
}

beforeAll(async () => {
  site = await startFixtureSite();
  made = mkdtempSync(join(tmpdir(), "wc-person-made-"));
  marked = await record(async (session) => {
    await session.page.getByRole("tab", { name: "Board Meetings" }).click();
    await driveAnnouncementsRecording(session);
  });
  // Stopped before anything was marked: the toolbar itself does not finish without a mark.
  // Another source, so that two Recordings started in the same second do not share a folder.
  unmarked = await record((session) => session.stop(), "stopped");
});
afterAll(async () => {
  await site.close();
  rmSync(made, { recursive: true, force: true });
});
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "wc-person-recording-"));
  chat = await openChat(root);
});
afterEach(async () => {
  await chat.close();
  rmSync(root, { recursive: true, force: true });
});

function copyOf(folder: RecordingFolder): RecordingFolder {
  cpSync(folder.dir, join(root, folder.id), { recursive: true });
  return openRecordingFolder(join(root, folder.id));
}

function compiled(folder: RecordingFolder): RecordingFolder {
  const copy = copyOf(folder);
  compileRecording(copy);
  return copy;
}

/** The Workflow without what a Proposal may change: how the List, its wait and the Fields are found. */
function apartFromFinding(workflow: Workflow): unknown {
  const text = JSON.stringify(workflow);
  const list = JSON.stringify(/"itemSelectors":(\[.*?\]),"/.exec(text)![1]);
  return JSON.parse(text, (_, value) => {
    if (value?.type === "forEach") return { ...value, itemSelectors: "chosen" };
    if (value?.type === "waitForElement" && JSON.stringify(JSON.stringify(value.selectors)) === list) return { ...value, selectors: "chosen" };
    if (value?.field) return { ...value, selectors: "chosen" };
    return value;
  });
}

/** What each selector tool answers: both refuse. One after the other, as the tools take one piece of work at a time. */
async function refusals(id: string): Promise<string[]> {
  const compared = await chat.call("compare_entries", { id });
  const proposed = await chat.call("propose_selectors", { id, ...PROPOSAL });
  expect([compared.isError, proposed.isError]).toEqual([true, true]);
  return [compared.text, proposed.text];
}

describe("a Recording a person made", () => {
  it("is listed, shows its markup and takes a Proposal, which changes only how the List and Fields are found", async () => {
    const folder = compiled(marked);
    const { id } = folder;
    const recorded = readFileSync(join(folder.dir, "bundle.json"));
    const before = folder.workflow()!;

    expect(await chat.ok("list_workflows")).toContain(`- ${id}: `);
    expect(await chat.ok("compare_entries", { id })).toContain(ANNOUNCEMENTS[0]!.subject);
    expect(await chat.ok("propose_selectors", { id, ...PROPOSAL })).toContain("Accepted");

    expect(readFileSync(join(folder.dir, "bundle.json")).equals(recorded)).toBe(true);
    const after = folder.workflow()!;
    expect(JSON.stringify(after)).toContain(JSON.stringify(PROPOSAL.list));
    expect(apartFromFinding(after)).toEqual(apartFromFinding(before));
    expect(JSON.stringify(apartFromFinding(after))).toContain('"type":"click"');
  });

  it("is refused once its Workflow is approved", async () => {
    const folder = compiled(marked);
    const approved = folder.workflow()!;
    folder.saveApproval(approved);

    const refused = await chat.call("propose_selectors", { id: folder.id, ...PROPOSAL });

    expect(refused.text).toContain("the person has approved this Workflow");
    expect(folder.workflow()).toEqual(approved);
  });
});

describe("a Recording whose selectors cannot be chosen", () => {
  it("is not known: the agent is pointed to list_workflows", async () => {
    for (const text of await refusals("zz-nothing")) expect(text).toContain('There is no Recording "zz-nothing". Call list_workflows');
  });

  it("has no Workflow yet: the agent is told how the person makes one", async () => {
    const folder = copyOf(marked);
    for (const text of await refusals(folder.id)) {
      expect(text).toContain("has no Workflow yet");
      expect(text).toContain(`npm run wc -- replay "${folder.dir}"`);
    }
  });

  it("has no marks, with or without a Workflow", async () => {
    const folder = copyOf(unmarked);
    for (const text of await refusals(folder.id)) expect(text).toContain("nothing was marked");
    compileRecording(folder);
    for (const text of await refusals(folder.id)) expect(text).toContain("nothing was marked");
  });

  it.each(["bundle.json", "flow.draft.json"])("has a corrupt %s: the agent is told to tell the person", async (file) => {
    const folder = compiled(marked);
    writeFileSync(join(folder.dir, file), "not JSON");
    for (const text of await refusals(folder.id)) {
      expect(text).toContain(`${file} in ${folder.id} cannot be read`);
      expect(text).toContain("Tell the person");
    }
  });
});
