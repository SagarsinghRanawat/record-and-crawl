/**
 * An agent's Proposal: selectors for the marked List and Fields, kept in the Workflow only when a Replay in a fresh
 * session gives the marked values. Everything else is refused, and leaves the folder as it was.
 */
import { cpSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ANNOUNCEMENTS, startFixtureSite, type FixtureSite } from "@webcrawler/fixture-site";
import { startRecording } from "@webcrawler/recorder";
import { driveAnnouncementsRecording } from "../../recorder/test/drive.js";
import {
  checkProposal,
  compareEntries,
  compileRecording,
  createRecordingFolder,
  hashWorkflow,
  hasUnresolvedFailure,
  openRecordingFolder,
  proposalsLeft,
  replayRecording,
  type Proposal,
  type RecordingFolder,
} from "../src/index.js";

/** The other panel's rows are hidden, and the table that every other session gets above it stands in a panel without an id. */
const GOOD: Proposal = {
  list: '.tab-pane.active[role="tabpanel"] tr:has(td)',
  fields: [
    { name: "subject", selector: "td:nth-child(1)" },
    { name: "announcement_date", selector: "xpath/./td[2]" },
    { name: "attachment_url", selector: ":scope > td:nth-child(3) a" },
    { name: "file_size", selector: "td:nth-child(4)" },
  ],
};
const withField = (name: string, selector: string): Proposal => ({
  ...GOOD,
  fields: GOOD.fields.map((field) => (field.name === name ? { name, selector } : field)),
});

let site: FixtureSite;
let root: string;
let recorded: RecordingFolder;
let copies = 0;

beforeAll(async () => {
  site = await startFixtureSite();
  root = mkdtempSync(join(tmpdir(), "wc-proposal-"));
  const url = `${site.url}/announcements`;
  recorded = createRecordingFolder(root, { url, schema: "custom" });
  const session = await startRecording({ url, outDir: recorded.dir, headless: true, openToolbarForTests: true, schema: "custom" });
  await driveAnnouncementsRecording(session);
  await session.finished;
  // A short wait for what is not there keeps the refusals quick.
  const compiled = compileRecording(recorded);
  if (!compiled.ok) throw new Error(compiled.error);
  recorded.saveWorkflow({ ...compiled.workflow, timeout: 3000 });
});
afterAll(async () => {
  await site.close();
  rmSync(root, { recursive: true, force: true });
});

function fresh(): RecordingFolder {
  copies += 1;
  const dir = join(root, `copy-${copies}`);
  cpSync(recorded.dir, dir, { recursive: true });
  return openRecordingFolder(dir);
}

const hasProposalFile = (folder: RecordingFolder) => existsSync(join(folder.dir, "proposal.json"));

describe("a Proposal that finds the marked values", () => {
  it("is saved as the only selectors of the List and its Fields, for this version of the Workflow, and replays", async () => {
    const folder = fresh();
    const before = folder.workflow()!;

    const outcome = await checkProposal(folder, GOOD);

    expect(outcome).toMatchObject({ status: "accepted", entries: { found: ANNOUNCEMENTS.length } });
    const saved = folder.workflow()!;
    const steps = saved.strategies[0]!.steps;
    expect(steps.find((step) => step.id === "wait-list")).toMatchObject({ selectors: [GOOD.list] });
    const loop = steps.find((step) => step.type === "forEach");
    expect(loop).toMatchObject({
      itemSelectors: [GOOD.list],
      steps: [{ fields: GOOD.fields.map(({ name, selector }) => ({ field: name, selectors: [selector] })) }],
    });
    // Only how things are found has changed: the steps, addresses and what a Field reads are as recorded.
    const withoutSelectors = (workflow: unknown) =>
      JSON.stringify(workflow, (key, value: unknown) => (key === "selectors" || key === "itemSelectors" ? undefined : value));
    expect(withoutSelectors(saved)).toBe(withoutSelectors(before));
    expect(folder.proposal()?.accepted?.workflowHash).toBe(hashWorkflow(saved));

    for (let session = 0; session < 2; session += 1) {
      const replay = await replayRecording(folder);
      expect(replay.items.map((item) => item.subject)).toEqual(ANNOUNCEMENTS.map((entry) => entry.subject));
      expect(replay.items.map((item) => item.announcement_date)).toEqual(ANNOUNCEMENTS.map((entry) => entry.date));
    }
  });
});

describe("a Proposal that is refused leaves the Workflow as it was", () => {
  const cases: [string, Proposal, object][] = [
    ["a List selector that finds nothing", { ...GOOD, list: "#gone tr" }, { status: "no-entries" }],
    ["a List selector that misses a marked entry", { ...GOOD, list: `${GOOD.list}:not(:nth-child(2))` }, { status: "values-differ" }],
    ["a Field selector that misses a marked value", withField("file_size", "td:nth-child(9)"), { status: "values-differ" }],
    ["a Field without a selector", { ...GOOD, fields: GOOD.fields.slice(1) }, { status: "not-the-marks", problems: ["The marked Field subject has no selector."] }],
    ["a Field that was not marked", { ...GOOD, fields: [...GOOD.fields, { name: "price", selector: "td" }] }, { status: "not-the-marks", problems: ['No Field "price" was marked.'] }],
    ["two selectors for one Field", { ...GOOD, fields: [...GOOD.fields, GOOD.fields[0]!] }, { status: "not-the-marks", problems: ['The Field "subject" has more than one selector.'] }],
    ["no selector for the List", { fields: GOOD.fields }, { status: "not-the-marks", problems: ["The marked List has no selector."] }],
  ];
  it.each(cases)("%s", async (_name, proposal, expected) => {
    const folder = fresh();
    const before = folder.workflow();
    expect(await checkProposal(folder, proposal)).toMatchObject(expected);
    expect(folder.workflow()).toEqual(before);
    expect(folder.proposal()?.accepted).toBeUndefined();
  });

  it("selectors that are not standard CSS or XPath", async () => {
    const folder = fresh();
    const before = folder.workflow();
    // One Proposal holds five selectors: each check starts a browser, so they go together.
    const foreign = [
      ["aria/Subject", "text/Subject", "pierce/td", "td:visible", "tr >> td"],
      ["text=Subject", "td:has-text('a')", "//td", "xpath/td[", "javascript:alert(1)"],
    ];
    for (const selectors of foreign) {
      const [list, ...rest] = selectors;
      const fields = GOOD.fields.map(({ name }, i) => ({ name, selector: rest[i]! }));
      expect(await checkProposal(folder, { list, fields })).toEqual({ status: "not-standard", selectors });
    }
    expect(await checkProposal(folder, withField("subject", "td:visible"))).toEqual({ status: "not-standard", selectors: ["td:visible"] });
    expect(folder.workflow()).toEqual(before);
  });

  it("stopped while it was being checked", async () => {
    const folder = fresh();
    const stop = new AbortController();
    const outcome = await checkProposal(folder, GOOD, { signal: stop.signal, onEvent: (e) => void (e.type === "entries" && stop.abort()) });
    expect(outcome.status).toBe("replay-failed");
    expect(hasProposalFile(folder)).toBe(false);
  });
});

describe("failed proposals are counted in the Recording folder", () => {
  it("counts a check that turns the selectors down, and starts again after an accepted one", async () => {
    const folder = fresh();
    await checkProposal(folder, { ...GOOD, list: "#gone tr" });
    await checkProposal(folder, withField("file_size", "td:nth-child(9)"));
    await checkProposal(folder, { fields: GOOD.fields });
    expect(openRecordingFolder(folder.dir).proposal()).toEqual({ failed: 2 });
    expect(hasUnresolvedFailure(folder)).toBe(true);

    await checkProposal(folder, GOOD);
    expect(folder.proposal()).toMatchObject({ failed: 0 });
    expect(hasUnresolvedFailure(folder)).toBe(false);

    // An accepted version stays accepted when a later proposal fails.
    await checkProposal(folder, { ...GOOD, list: "#gone tr" });
    expect(folder.proposal()).toMatchObject({ failed: 1 });
    expect(hasUnresolvedFailure(folder)).toBe(false);
  }, 180_000); // five checks, each in a browser of its own

  it("refuses the fourth before it looks at it", async () => {
    const folder = fresh();
    for (let i = 0; i < 3; i += 1) folder.saveFailedProposal();
    expect(proposalsLeft(folder)).toBe(0);
    expect(await checkProposal(folder, GOOD)).toEqual({ status: "no-more-proposals" });
    expect(folder.proposal()).toEqual({ failed: 3 });
  });

  it("still says a window was opened when the approval arrives during the check there", async () => {
    const folder = fresh();
    const refusing = JSON.stringify(folder.workflow()).replaceAll(`${site.url}/announcements"`, `${site.url}/refused-once?visit=late"`);
    const workflow = folder.saveWorkflow(JSON.parse(refusing));
    const outcome = await checkProposal(folder, GOOD, { headless: true, onEvent: () => folder.saveApproval(workflow) });
    expect(outcome).toEqual({ status: "approved", openedWindow: true });
  });

  it("does not count a website that does not answer, which is visited a second time", async () => {
    const folder = fresh();
    const unanswered = JSON.stringify(folder.workflow()).replaceAll(`${site.url}/announcements"`, 'http://127.0.0.1:1/"');
    folder.saveWorkflow(JSON.parse(unanswered));
    expect(await checkProposal(folder, GOOD, { headless: true })).toMatchObject({ status: "refused-by-website", openedWindow: true });
    expect(await compareEntries(folder, { headless: true })).toMatchObject({ status: "refused-by-website", openedWindow: true });
    expect(folder.proposal()).toBeUndefined();
  });
});

describe("a Workflow that is no longer open to a Proposal", () => {
  it("is refused once approved, and when the approval arrives while the check runs", async () => {
    const folder = fresh();
    const before = folder.workflow()!;
    expect(await checkProposal(folder, GOOD, { onEvent: () => folder.saveApproval(before) })).toEqual({ status: "approved" });
    expect(await checkProposal(folder, GOOD)).toEqual({ status: "approved" });
    expect(folder.workflow()).toEqual(before);
    expect(folder.isApproved()).toBe(true);
  });

  it("is refused when it changed while the check ran, so the change is not lost", async () => {
    const folder = fresh();
    const edited = { ...folder.workflow()!, title: "Edited meanwhile" };
    expect(await checkProposal(folder, GOOD, { onEvent: () => void folder.saveWorkflow(edited) })).toEqual({ status: "changed" });
    expect(folder.workflow()).toEqual(edited);
  });
});

describe("comparing entries", () => {
  it("finds the marked entries by their values, although every recorded selector is out of date", async () => {
    const folder = fresh();
    const outOfDate = JSON.stringify(folder.workflow(), (key, value: unknown) => (key === "itemSelectors" || key === "selectors" ? [["#gone"]] : value));
    folder.saveWorkflow(JSON.parse(outOfDate));

    const comparison = await compareEntries(folder);

    if (comparison.status !== "compared") throw new Error(comparison.error);
    const { fits, places } = comparison.visits[0].markup!.list!;
    expect(fits).toBe(1);
    const { fitting: marked, others, count } = places[0]!;
    expect(marked.map((entry) => entry.place)).toEqual([2, 3]); // after the heading row
    expect(marked[0]!.markup).toContain(ANNOUNCEMENTS[0]!.subject);
    expect(count).toBe(ANNOUNCEMENTS.length + 1);
    expect(others.map((entry) => entry.place)).toEqual([1, 4, 5, 6, 7]);
  });

  it("says so when the marked values are not on the page", async () => {
    const folder = fresh();
    const recording = folder.recording();
    folder.saveRecording({ ...recording, golden: recording.golden.map((item) => ({ ...item, subject: "Withdrawn" })) });
    const url = `${site.url}/announcements`;
    expect(await compareEntries(folder)).toEqual({ status: "compared", visits: [{ url }, { url }] });
  });

  it("reads each of two visits in a session of its own", async () => {
    const comparison = await compareEntries(fresh());
    if (comparison.status !== "compared") throw new Error(comparison.error);
    const panelIds = comparison.visits.map(({ markup }) => /id="(tab-\w+)-0"/.exec(JSON.stringify(markup).replaceAll('\\"', '"'))?.[1]);
    expect(new Set(panelIds).size).toBe(2);
  });
});
