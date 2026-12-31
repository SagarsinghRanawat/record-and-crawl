/**
 * An agent's Proposal: selectors for the marked List and Fields, kept in the Workflow only when a Replay in a fresh
 * session gives the marked values. Everything else is refused, and leaves the folder as it was.
 */
import { cpSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ANNOUNCEMENTS, startFixtureSite, type FixtureSite } from "@webcrawler/fixture-site";
import { startRecording } from "@webcrawler/recorder";
import { driveAnnouncementsRecording } from "../../recorder/test/drive.js";
import {
  checkProposal,
  compareEntries,
  compileRecording,
  createRecordingFolder,
  findingsToApprove,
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

// Several Replays each, and other test files keep the computer busy.
describe("a Proposal that gives the marked values, and something else in other entries", { timeout: 180_000 }, () => {
  const NEWEST_ONLY = withField("subject", "span[data-teams]");
  const EMPTY = { kind: "empty-field", field: "subject", count: 4, of: 6 } as const;
  const confirmed = [{ kind: "empty-field", field: "subject" }] as const;

  it.each([
    ["a Field that only the newest rows have", NEWEST_ONLY, [EMPTY]],
    ["the subject's own link instead of the attachment", withField("attachment_url", "a"), [{ kind: "other-part", field: "attachment_url", count: 2, of: 6 }]],
    ["the rows of another tab", { ...GOOD, list: '[role="tabpanel"] tr:has(td)' }, [{ kind: "outside-list", count: 2, of: 8 }]],
  ])("is not saved before the agent confirms it: %s", async (_name, proposal, findings) => {
    const folder = fresh();
    const before = folder.workflow();
    expect(await checkProposal(folder, proposal)).toEqual({ status: "unconfirmed", findings });
    expect(folder.workflow()).toEqual(before);
    expect(folder.proposal()?.accepted).toBeUndefined();
  });

  it("counts every entry, however many there are", async () => {
    const folder = fresh();
    folder.saveWorkflow(JSON.parse(JSON.stringify(folder.workflow()).replaceAll("/announcements", "/announcements?older=9")));
    expect(await checkProposal(folder, NEWEST_ONLY)).toEqual({ status: "unconfirmed", findings: [{ ...EMPTY, count: 13, of: 15 }] });
  });

  it("is saved with the finding and its count once that was asked and confirmed", async () => {
    const folder = fresh();
    // Before it was asked, a confirmation is of no use.
    expect((await checkProposal(folder, NEWEST_ONLY, { confirmed })).status).toBe("unconfirmed");
    expect(await checkProposal(folder, NEWEST_ONLY, { confirmed })).toMatchObject({ status: "accepted", confirmed: [EMPTY] });
    expect(folder.proposal()).toMatchObject({ accepted: { workflowHash: hashWorkflow(folder.workflow()!), confirmed: [EMPTY] } });

    // The Watch replay counts again, for the person; no other Replay does.
    const watched = await replayRecording(folder, { watch: true, headless: true });
    expect(findingsToApprove(folder, watched)).toEqual([EMPTY]);
    expect((await replayRecording(folder)).comparison).not.toHaveProperty("findings");
  });

  it("still counts as confirmed when the Watch replay drops an out-of-date selector of a click", async () => {
    const folder = fresh();
    const workflow = folder.workflow()!;
    const [ui] = workflow.strategies;
    const [open, ...rest] = ui!.steps;
    const click = { id: "open-tab", type: "click", selectors: ["#gone", "nav a"], offsetX: 1, offsetY: 1 };
    folder.saveWorkflow({ ...workflow, strategies: [{ ...ui, steps: [open, ...rest.slice(0, 1), click, ...rest.slice(1)] }] });
    await checkProposal(folder, NEWEST_ONLY);
    await checkProposal(folder, NEWEST_ONLY, { confirmed });

    // Failed proposals since then stay counted.
    folder.saveFailedProposal();
    const watched = await replayRecording(folder, { watch: true, headless: true });

    expect(JSON.stringify(folder.workflow())).not.toContain("#gone");
    expect(folder.proposal()).toMatchObject({ failed: 1 });
    expect(hasUnresolvedFailure(folder)).toBe(false);
    expect(findingsToApprove(folder, watched)).toEqual([EMPTY]);
  });

  it("is asked again for other selectors, and for a finding that was not confirmed", async () => {
    const folder = fresh();
    await checkProposal(folder, NEWEST_ONLY);
    const wrongLinkToo = { ...NEWEST_ONLY, fields: NEWEST_ONLY.fields.map((field) => (field.name === "attachment_url" ? { ...field, selector: "a" } : field)) };
    const both = [EMPTY, { kind: "other-part", field: "attachment_url", count: 2, of: 6 }];
    expect(await checkProposal(folder, wrongLinkToo, { confirmed })).toEqual({ status: "unconfirmed", findings: both });
    expect(await checkProposal(folder, wrongLinkToo, { confirmed })).toEqual({ status: "unconfirmed", findings: both });
    // The question is now about those selectors, no longer about the first ones.
    expect((await checkProposal(folder, NEWEST_ONLY, { confirmed })).status).toBe("unconfirmed");
  });

  it("is a question and not a failed proposal, also when the website had to be opened in a window", async () => {
    const folder = fresh();
    folder.saveFailedProposal();
    const refusing = JSON.stringify(folder.workflow()).replaceAll(`${site.url}/announcements"`, `${site.url}/refused-once?visit=asked&announcements=1"`);
    folder.saveWorkflow(JSON.parse(refusing));
    expect(await checkProposal(folder, NEWEST_ONLY, { headless: true })).toEqual({ status: "unconfirmed", findings: [EMPTY], openedWindow: true });
    expect(folder.proposal()).toMatchObject({ failed: 1, asked: { findings: [EMPTY] } });
  });

  it("does not touch the Proposal that was accepted before it", async () => {
    const folder = fresh();
    await checkProposal(folder, GOOD);
    const { accepted } = folder.proposal()!;
    await checkProposal(folder, NEWEST_ONLY);
    expect(folder.proposal()).toMatchObject({ accepted, asked: { findings: [EMPTY] } });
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

/** On Linux, Chrome does not say that a page crashed, so nothing can react to it (issue #61). */
const isCrashReported = process.platform !== "linux";

describe("a page that is gone before the visit is over", () => {
  const launch = chromium.launch.bind(chromium);
  let browser: Browser | undefined;
  beforeEach(() => {
    vi.spyOn(chromium, "launch").mockImplementation(async (options) => (browser = await launch(options)));
  });
  afterEach(() => vi.restoreAllMocks());

  /** Ends the page in the browser that the visit opens, while the visit looks for what is not there. */
  async function endPage(how: (page: Page) => Promise<unknown>): Promise<void> {
    const page = () => browser?.contexts().flatMap((context) => context.pages()).find((open) => open.url().endsWith("/notices"));
    await expect.poll(page, { timeout: 20_000 }).toBeDefined();
    await how(page()!);
    browser = undefined;
  }
  const crash = async (page: Page) => (await page.context().newCDPSession(page)).send("Page.crash").catch(() => undefined);

  it.each([
    { name: "closed", how: (page: Page) => page.close(), happens: true },
    { name: "crashed", how: crash, happens: isCrashReported },
  ].filter(({ happens }) => happens))("says nothing about the selectors, and is no failed proposal: $name", async ({ how }) => {
    const folder = fresh();
    const elsewhere = JSON.stringify(folder.workflow()).replaceAll(`${site.url}/announcements"`, `${site.url}/notices"`);
    folder.saveWorkflow({ ...JSON.parse(elsewhere), timeout: 20_000 });
    const isGone = expect.stringContaining("before the visit was over");

    const [checked] = await Promise.all([checkProposal(folder, GOOD, { headless: true }), endPage(how)]);
    expect(checked).toEqual({ status: "replay-failed", error: isGone });
    expect(hasProposalFile(folder)).toBe(false);

    const [compared] = await Promise.all([compareEntries(folder, { headless: true }), endPage(how)]);
    expect(compared).toEqual({ status: "visit-failed", error: isGone });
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
