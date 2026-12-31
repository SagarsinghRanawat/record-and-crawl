/**
 * The tools as a chat app uses them, with scripted calls instead of an LLM and a person who presses the buttons on the
 * approval page. From a request to an approved, tested Workflow, and everything the program refuses on the way.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { startFixtureSite, type FixtureSite } from "@webcrawler/fixture-site";
import { listRecordings, openRecordingFolder, type RecordingFolder } from "@webcrawler/recordings";
import { openChat, proposeAndWatch, refOf, refOnceShown, type Chat, type Selectors } from "./chat.js";

// The longest of these records a Workflow and replays it three times: over a minute on a busy Windows or Mac.
vi.setConfig({ testTimeout: 180_000 });

let site: FixtureSite;
let root: string;
let chat: Chat;

beforeAll(async () => {
  site = await startFixtureSite();
});
afterAll(() => site.close());
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "wc-chat-"));
  chat = await openChat(root);
});
afterEach(async () => {
  await chat.close();
  rmSync(root, { recursive: true, force: true });
});

const act = (action: Record<string, unknown>) => chat.call("act", { action });
const onlyFolder = (): RecordingFolder => {
  const [entry] = listRecordings(root);
  if (!entry) throw new Error("no Recording was saved");
  return entry.folder;
};
/** This site under its other name: another website to the browser. */
const otherWebsite = () => site.url.replace("127.0.0.1", "localhost");
const searchPage = () => `${site.url}/search-notices?partner=${encodeURIComponent(`${otherWebsite()}/notices`)}`;

/** For what recordFilings marks. */
const FILINGS: Selectors = { list: "li.filing", fields: { title: "a.title", published: "time" } };

/** Records the Company filings List, and returns the Workflow's id. */
async function recordFilings(maxItems = 15): Promise<string> {
  await chat.ok("explore", { url: `${site.url}/markets` });
  const outline = await chat.ok("start_recording", { url: `${site.url}/markets`, asked: "the latest company filings", max_items: maxItems });
  expect(outline).toMatch(/^Recording\./);
  const { text: filings } = await act({ kind: "click", ref: await refOnceShown(chat, /link "Company filings"/) });
  await chat.ok("mark_list", { first: refOf(filings, /link "Interim report 25"/), second: refOf(filings, /link "Annual report 24"/) });
  await chat.ok("mark_field", { ref: refOf(filings, /link "Interim report 25"/), name: "title", read: "text" });
  await chat.ok("mark_field", { ref: refOf(filings, /"30 Nov 2026"/), name: "published" });
  expect(await chat.ok("mark_next_page", { ref: refOf(filings, /link "Next/) })).toContain("Only the page's own script knows");
  const finished = await chat.ok("finish_recording");
  const id = /Workflow id: (\S+)/.exec(finished)?.[1];
  if (!id) throw new Error(`no Workflow id in: ${finished}`);
  return id;
}

describe("from a request to a tested Workflow", () => {
  it("records a List over several pages, and needs no agent to collect it again", async () => {
    const id = await recordFilings();
    const steps = await chat.ok("show_steps", { id });
    expect(steps).toContain('Click "Company filings"');
    expect(steps).toContain("Collect title, published");

    const watched = await proposeAndWatch(chat, id, FILINGS);
    expect(watched).toContain('{"title":"Interim report 25","published":"2026-11-30"}');
    expect(await chat.ok("request_approval", { id })).toContain("The person approved");
    expect(chat.questions[0]).toContain("Interim report 25");
    expect(await chat.ok("unattended_test", { id })).toContain("The Unattended test passed.");

    const run = await chat.ok("run_workflow", { id });
    expect(run).toContain("15+ Items from 2 pages");
    expect(onlyFolder().items()).toHaveLength(15);
    expect(await chat.ok("list_workflows")).toMatch(/"the latest company filings" \(approved, tested, last Replay .*: 15 Items\)/);
  });

  it("leaves exploring out of the Recording, and what the person asked out of the Workflow", async () => {
    const outline = await chat.ok("explore", { url: `${site.url}/markets` });
    await act({ kind: "click", ref: refOf(outline, /link "Indices"/) });
    await recordFilings();
    const folder = onlyFolder();
    expect(folder.recording().actions.map((action) => action.step.type)).toEqual(["navigate", "click"]);
    expect(folder.recording().status).toBe("finished");
    expect(folder.metadata()?.agent).toEqual({ asked: "the latest company filings", maxItems: 15 });
    expect(readFileSync(folder.workflowFile, "utf8")).not.toContain("the latest company filings");
  });

  it("gets past a cookie notice, searches and filters, all as steps of the Workflow", async () => {
    await chat.ok("explore", { url: searchPage() });
    const outline = await chat.ok("start_recording", { url: searchPage(), asked: "meeting notices", max_items: 10 });
    // The notice is back, although a fresh window is all that exploring and recording have in common.
    await act({ kind: "click", ref: refOf(outline, /button "Accept"/) });
    const chosen = await act({ kind: "choose", ref: refOf(outline, /select "Type"/), option: "Meetings" });
    expect(chosen.text).toContain('chosen "Meetings"');
    const { text: found } = await act({ kind: "type", ref: refOf(outline, /text box "Words"/), text: "general", enter: true });
    await chat.ok("mark_list", { first: refOf(found, /"Notice of annual general meeting"/), second: refOf(found, /"Results of general meeting"/) });
    await chat.ok("mark_field", { ref: refOf(found, /"Notice of annual general meeting"/), name: "title", read: "text" });
    const finished = await chat.ok("finish_recording");
    expect(finished).toContain('to "Meetings"');
    expect(finished).toContain('to "general"');
    const steps = onlyFolder().recording().actions.map((action) => action.step.type);
    // Accept; the drop-down; the text box, its text and Enter. Not the clicks the browser adds to these by itself.
    expect(steps).toEqual(["navigate", "click", "change", "click", "change", "keyDown", "keyUp"]);
    const id = onlyFolder().id;
    const watched = await chat.ok("watch_replay", { id });
    expect(watched).toContain("2 Items from 1 page");
  });

  it("opens a menu by resting the pointer on it", async () => {
    await chat.ok("explore", { url: `${site.url}/markets` });
    const outline = await chat.ok("start_recording", { url: `${site.url}/markets`, asked: "notices" });
    const { text: menu } = await act({ kind: "hover", ref: refOf(outline, /button "Publications/) });
    const { text: notices } = await act({ kind: "click", ref: refOf(menu, /new: .*link "Notices"/) });
    expect(notices).toContain("Change of registered office");
    await chat.ok("mark_field", { ref: refOf(notices, /heading "Notices"/), name: "heading" });
    const finished = await chat.ok("finish_recording");
    expect(finished).toContain('Rest the pointer on "Publications');
    expect(await chat.ok("watch_replay", { id: onlyFolder().id })).toContain('{"heading":"Notices"}');
  });
});

describe("a website that generates its ids and classes anew for every session", () => {
  it("is collected with the selectors the agent chose, where the recorder's own find nothing", async () => {
    const url = `${site.url}/announcements`;
    await chat.ok("explore", { url });
    const outline = await chat.ok("start_recording", { url, asked: "the announcements" });
    const first = refOf(outline, /"Notice about a material subsidiary"/);
    await chat.ok("mark_list", { first, second: refOf(outline, /"Investor meeting on 15 December"/) });
    await chat.ok("mark_field", { ref: first, name: "subject" });
    await chat.ok("finish_recording");
    const { id } = onlyFolder();
    onlyFolder().saveWorkflow({ ...onlyFolder().workflow()!, timeout: 5000 }); // a short wait for what is not there
    const recorded = readFileSync(onlyFolder().workflowFile, "utf8");
    const generatedName = /[#.](tab-\w+)-/.exec(recorded)?.[1]; // an id or a class
    expect(generatedName).toBeDefined();

    expect(await chat.ok("watch_replay", { id })).toContain("Replaying the Recording failed");
    expect(await chat.ok("compare_entries", { id })).toContain("The marked entries were found");
    const chosen = { list: '.active[role="tabpanel"] tr:has(td)', fields: { subject: "td:nth-child(1)" } };
    expect(await proposeAndWatch(chat, id, chosen)).toContain("Notice of the board meeting");
    expect(readFileSync(onlyFolder().workflowFile, "utf8")).not.toContain(generatedName);
    expect(await chat.ok("request_approval", { id })).toContain("The person approved");
    expect(await chat.ok("unattended_test", { id })).toContain("The Unattended test passed.");
  });
});

describe("only the person approves", () => {
  it("runs nothing by itself before they have, and again after the Workflow changed", async () => {
    const id = await recordFilings();
    expect((await chat.call("unattended_test", { id })).text).toContain("has not approved this version");
    await proposeAndWatch(chat, id, FILINGS);

    chat.person.presses = "Do not approve";
    expect(await chat.ok("request_approval", { id })).toContain("Not approved");
    expect(onlyFolder().isApproved()).toBe(false);

    chat.person.presses = "Approve";
    await chat.ok("request_approval", { id });
    expect(onlyFolder().isApproved()).toBe(true);
    expect((await chat.call("run_workflow", { id })).text).toContain("has not passed the Unattended test");
    await chat.ok("unattended_test", { id });
    expect(onlyFolder().isApproved()).toBe(true); // the test ran the approved version, and did not make a new one

    const { workflowFile } = onlyFolder();
    writeFileSync(workflowFile, readFileSync(workflowFile, "utf8").replace("/markets", "/filings"));
    expect((await chat.call("run_workflow", { id })).text).toContain("has not approved this version");
    expect((await chat.call("request_approval", { id })).text).toContain("changed since your proposal was accepted. Call propose_selectors again");
  });

  it("asks nobody while the Watch replay does not give the values that were marked", async () => {
    const id = await recordFilings();
    await proposeAndWatch(chat, id, FILINGS);
    const folder = onlyFolder();
    const recording = folder.recording();
    folder.saveRecording({ ...recording, golden: recording.golden.map((item) => ({ ...item, title: "Another title" })) });

    expect(await chat.ok("watch_replay", { id })).toContain("do not match the values you marked");
    const refused = await chat.call("request_approval", { id });
    expect(refused).toMatchObject({ isError: true });
    expect(refused.text).toContain("did not give the marked values");
    expect(refused.text).toContain("propose_selectors");
    expect(chat.questions).toEqual([]);
  });

  it("asks for a Workflow limited to fewer Items than were marked", async () => {
    const id = await recordFilings(1);
    await proposeAndWatch(chat, id, FILINGS);
    expect(await chat.ok("request_approval", { id })).toContain("The person approved");
  });

  it("never tells the model where the approval page is, and has no tool that takes an approval", async () => {
    const id = await recordFilings();
    await proposeAndWatch(chat, id, FILINGS);
    const answer = await chat.ok("request_approval", { id });
    expect(answer).not.toMatch(/http|127\.0\.0\.1/);
    expect((await chat.toolNames()).filter((name) => /approv/.test(name))).toEqual(["request_approval"]);
  });
});

describe("what the program refuses", () => {
  it("types nothing into password and payment fields", async () => {
    const outline = await chat.ok("explore", { url: searchPage() });
    await act({ kind: "click", ref: refOf(outline, /button "Accept"/) });
    for (const field of [/text box "Secret"/, /text box "Card number"/]) {
      const typed = await act({ kind: "type", ref: refOf(outline, field), text: "1234" });
      expect(typed).toMatchObject({ isError: true, text: expect.stringContaining("password, a payment or a one-time code") });
    }
    expect((await act({ kind: "type", ref: refOf(outline, /text box "Member number"/), text: "7" })).isError).toBe(false);
  });

  it("stays on the website the person named, unless they allow another", async () => {
    const outline = await chat.ok("explore", { url: searchPage() });
    await act({ kind: "click", ref: refOf(outline, /button "Accept"/) });
    const partner = refOf(outline, /link "Partner website"/);

    chat.person.presses = "Do not approve";
    expect((await act({ kind: "click", ref: partner })).text).toContain("the person did not allow that");
    expect(await chat.ok("look")).toContain(`Page: ${site.url}/search-notices`);
    expect((await chat.call("start_recording", { url: `${otherWebsite()}/notices`, asked: "x" })).text).toContain("the website the person named");
    expect((await chat.call("explore", { url: `${otherWebsite()}/notices` })).text).toContain("did not allow");
    expect(chat.questions).toHaveLength(2);

    chat.person.presses = "Approve";
    expect(await chat.ok("explore", { url: `${otherWebsite()}/notices` })).toContain("Change of registered office");
  });

  it("does not follow a link into a new tab, or act on what is no longer there", async () => {
    const outline = await chat.ok("explore", { url: searchPage() });
    const accept = refOf(outline, /button "Accept"/);
    expect((await act({ kind: "click", ref: refOf(outline, /button "Search"/) })).text).toContain("something else on the page covers it");
    expect((await act({ kind: "click", ref: accept })).text).toContain("gone: ");
    expect((await act({ kind: "click", ref: accept })).text).toContain("no longer on the page as you saw it");
    expect((await act({ kind: "click", ref: refOf(outline, /link "Printable list"/) })).text).toContain("opens a new tab");
  });

  it("stops after 60 page actions, and after one repeat of the Recording, until the person lets it go on", async () => {
    const url = `${site.url}/notices`;
    await chat.ok("explore", { url });
    for (let i = 0; i < 2; i += 1) await chat.ok("start_recording", { url, asked: "notices" });
    expect((await chat.call("start_recording", { url, asked: "notices" })).text).toContain("the Recording and its one repeat are used");
    chat.person.presses = "Do not approve";
    expect((await chat.call("explore", { url })).text).toContain("did not let you go on");
    chat.person.presses = "Approve";
    await chat.ok("explore", { url });
    chat.person.presses = "Let it go on"; // the Check-ins on the way
    for (let i = 0; i < 60; i += 1) await chat.ok("act", { action: { kind: "press", key: "Escape" } });
    chat.person.presses = "Approve";
    expect((await act({ kind: "press", key: "Escape" })).text).toContain("all 60 page actions are used");
  }, 120_000);

  it("finishes no Recording without a Field, and keeps a stopped one as stopped early", async () => {
    await chat.ok("explore", { url: `${site.url}/notices` });
    expect((await chat.call("mark_next_page", { ref: "e1" })).text).toContain("Nothing is being recorded");
    await chat.ok("start_recording", { url: `${site.url}/notices`, asked: "notices" });
    expect((await chat.call("finish_recording")).text).toContain("No Field is marked yet");
    await chat.ok("stop");
    expect(onlyFolder().recording().status).toBe("aborted");
    expect((await chat.call("look")).text).toContain("No window is open");
  });

  it("marks nothing the person could not see", async () => {
    await chat.ok("explore", { url: `${site.url}/hostile-notices` });
    const outline = await chat.ok("start_recording", { url: `${site.url}/hostile-notices`, asked: "notices" });
    expect((await chat.call("mark_field", { ref: refOf(outline, /"Covered text"/), name: "title" })).text).toContain("Not marked");
    chat.person.presses = "Do not approve";
    const elsewhere = refOf(outline, /link "More notices"/);
    expect((await chat.call("mark_next_page", { ref: elsewhere })).text).toContain("has not approved leaving");
  });
});

describe("work that takes longer than a chat app waits", () => {
  it("goes on, takes no other work meanwhile, and can be collected or stopped", async () => {
    const id = await recordFilings();
    await proposeAndWatch(chat, id, FILINGS);
    const impatient = await openChat(root, { answerWithinMs: 500 });
    try {
      expect(await impatient.ok("watch_replay", { id })).toContain("Still going: the Watch replay");
      expect((await impatient.call("list_workflows")).text).toContain("Not now: the Watch replay is not finished");
      await expect.poll(() => impatient.call("wait").then((a) => a.text), { timeout: 30_000 }).toContain("Interim report 25");

      impatient.person.presses = "nothing";
      expect(await impatient.ok("request_approval", { id })).toContain("Still going: waiting for the person");
      // Stopping takes the person's page away, so on a slow computer let it open first.
      await expect.poll(() => impatient.questions, { timeout: 30_000 }).toHaveLength(1);
      await impatient.ok("stop");
      expect(openRecordingFolder(join(root, id)).isApproved()).toBe(false);
      expect(await impatient.ok("list_workflows")).toContain("not approved");
    } finally {
      await impatient.close();
    }
  });
});

describe("choosing in a drop-down", () => {
  it("chooses only the option asked for, past one that starts the same, and leaves the drop-down as it was", async () => {
    await chat.ok("explore", { url: searchPage() });
    const outline = await chat.ok("start_recording", { url: searchPage(), asked: "director notices" });
    await act({ kind: "click", ref: refOf(outline, /button "Accept"/) });
    const type = refOf(outline, /select "Type"/);
    const options = 'options "All types | Meetings | Dividends | Directors"';
    const choose = async (option: string) => (await act({ kind: "choose", ref: type, option })).text;
    expect(await choose("Directors")).toContain(`chosen "Directors", ${options}`);
    expect(await choose("All types")).toContain(`chosen "All types", ${options}`);
    expect(await choose("Bonds")).toContain('It has no option "Bonds"');
    await chat.ok("mark_field", { ref: refOf(outline, /heading "Search notices"/), name: "heading" });
    await chat.ok("finish_recording");
    const steps = onlyFolder().recording().actions.map((action) => action.step);
    expect(steps.flatMap((step) => (step.type === "change" ? [step.value] : []))).toEqual(["Directors", "All types"]);
  });
});

describe("a drop-down that loads its options when it is opened", () => {
  it("is opened by the agent to choose, and by the Replay as well", async () => {
    const url = `${site.url}/search-notices?types=on-open`;
    await chat.ok("explore", { url });
    const outline = await chat.ok("start_recording", { url, asked: "meeting notices", max_items: 10 });
    await act({ kind: "click", ref: refOf(outline, /button "Accept"/) });
    const type = refOf(outline, /select "Type"/);
    expect((await act({ kind: "choose", ref: type, option: "Meetings" })).text).toContain("click it, look at the page, then choose");
    await act({ kind: "click", ref: type });
    await expect.poll(() => chat.ok("look"), { timeout: 10_000 }).toContain("Meetings");
    expect((await act({ kind: "choose", ref: type, option: "Meetings" })).text).toContain('chosen "Meetings"');
    const { text: found } = await act({ kind: "type", ref: refOf(outline, /text box "Words"/), text: "general", enter: true });
    const firstTitle = refOf(found, /"Notice of annual general meeting"/);
    await chat.ok("mark_list", { first: firstTitle, second: refOf(found, /"Results of general meeting"/) });
    await chat.ok("mark_field", { ref: firstTitle, name: "title", read: "text" });
    await chat.ok("finish_recording");
    const steps = onlyFolder().recording().actions.map((action) => action.step.type);
    expect(steps).toEqual(["navigate", "click", "change", "click", "change", "keyDown", "keyUp"]);
    expect(await chat.ok("watch_replay", { id: onlyFolder().id })).toContain("2 Items from 1 page");
  });
});

describe("a Recording that ends on a document", () => {
  it("is still saved when the window shows a PDF", async () => {
    await chat.ok("explore", { url: `${site.url}/filings` });
    const outline = await chat.ok("start_recording", { url: `${site.url}/filings`, asked: "one filing" });
    await chat.ok("mark_field", { ref: refOf(outline, /heading "Company filings"/), name: "heading" });
    await act({ kind: "click", ref: refOf(outline, /link "Interim report 25"/) });
    const started = Date.now();
    expect(await chat.ok("finish_recording")).toContain("heading");
    expect(Date.now() - started).toBeLessThan(25_000);
  }, 60_000);
});
