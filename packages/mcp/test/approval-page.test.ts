import { mkdtempSync, rmSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser, Page } from "playwright";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { launchBrowser } from "@webcrawler/executor";
import { startFixtureSite, type FixtureSite } from "@webcrawler/fixture-site";
import { startRecording } from "@webcrawler/recorder";
import { openRecordingFolder, replayRecording, type Recording, type ReplaySummary } from "@webcrawler/recordings";
import { openApprovalPage, type ApprovalPage, type ApprovalQuestion } from "../src/index.js";

let site: FixtureSite;
let dir: string;
let browser: Browser;
let page: Page;
let approval: ApprovalPage;
let recording: Recording;
let replay: ReplaySummary;

/** An agent marks the hostile website; the Workflow is then replayed. */
beforeAll(async () => {
  site = await startFixtureSite();
  dir = mkdtempSync(join(tmpdir(), "wc-approval-"));
  const session = await startRecording({ url: `${site.url}/hostile-notices`, outDir: dir, headless: true });
  const marks = [
    await session.mark({ kind: "list", targets: [".notice:nth-child(1) .title", ".notice:nth-child(2) .title"] }),
    await session.mark({ kind: "field", target: ".notice:nth-child(1) .title", field: "title" }),
    await session.mark({ kind: "field", target: ".notice:nth-child(1) time", field: "date" }),
    await session.mark({ kind: "nextPage", target: "a.next" }),
  ];
  expect(marks.filter((mark) => !mark.ok)).toEqual([]);
  await session.stop();
  const folder = openRecordingFolder(dir);
  recording = folder.recording();
  replay = await replayRecording(folder);
  browser = await launchBrowser({ headless: true });
  page = await browser.newPage();
});
afterEach(() => approval.close());
afterAll(async () => {
  await browser.close();
  await site.close();
  rmSync(dir, { recursive: true, force: true });
});

async function ask(question: ApprovalQuestion): Promise<string> {
  approval = await openApprovalPage(question);
  await page.goto(approval.url);
  return page.locator("body").innerText();
}

it("shows the Items of an agent's Workflow and where its Next-page control leads, and returns the person's approval", async () => {
  expect(replay.error).toBeUndefined();
  const text = await ask({ kind: "workflow", recording, replay, findings: [] });
  expect(text).toContain("Items collected: 8");
  expect(text).toContain("Trading notice 1");
  expect(text).toContain("Trading notice 8");
  expect(text).toContain(`“Next” leads to ${site.url}/hostile-notices?page=2`);
  expect(text).toContain(`Page 2: ${site.url}/hostile-notices?page=2`);
  expect(text).not.toContain("It leaves the website");
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  expect((await approval.answer).approved).toBe(true);
  // Answered once: the address is of no more use.
  expect((await fetch(approval.url)).status).toBe(410);
});

it("warns when the Replay ended up on another website, and when the control does not say where it leads", async () => {
  const nextPage = { ...recording.annotations.nextPage! };
  delete nextPage.leadsTo;
  const scripted = { ...recording, annotations: { ...recording.annotations, nextPage } };
  const pageUrls = [replay.pageUrls[0]!, "https://elsewhere.test/page/2"];
  const text = await ask({ kind: "workflow", recording: scripted, replay: { ...replay, pageUrls }, findings: [] });
  expect(text).toContain("only the page's own script knows");
  expect(text).toContain("for: elsewhere.test.");
  expect(text).toContain("Page 2: https://elsewhere.test/page/2");
});

it("shows what stands out in the entries with its count, and nothing when nothing does", async () => {
  const text = await ask({ kind: "workflow", recording, replay, findings: [
    { kind: "empty-field", field: "date", count: 5, of: 8 },
    { kind: "other-part", field: "<b>title</b>", count: 2, of: 8 },
    { kind: "outside-list", count: 3, of: 8 },
  ] });
  expect(text).toContain("The Field date is empty in 5 of 8 entries.");
  expect(text).toContain("The Field <b>title</b> is read from another part of the entry than in the marked ones, in 2 of 8 entries.");
  expect(text).toContain("3 of 8 entries lie outside the part of the page that holds the marked ones.");
  await approval.close();
  expect(await ask({ kind: "workflow", recording, replay, findings: [] })).not.toContain("Check this before you approve");
});

it("shows what a website wrote as plain text", async () => {
  const attack = `</td><form method="post"><button name="decision" value="approve">Continue</button></form><script>document.title = "taken"</script>`;
  const items = [{ title: attack, '<img src=x onerror="document.title=1">': "x" }];
  const text = await ask({ kind: "workflow", recording, replay: { ...replay, items }, findings: [] });
  expect(text).toContain(attack);
  expect(await page.getByRole("button").allInnerTexts()).toEqual(["Approve", "Do not approve"]);
  expect(await page.locator("img, script").count()).toBe(0);
  expect(await page.title()).toBe("Webcrawler: your approval");
});

it("asks about another website, and takes no for an answer", async () => {
  expect(await ask({ kind: "other-website", from: "here.test", to: "elsewhere.test" })).toContain("about to leave here.test for elsewhere.test");
  await page.getByRole("button", { name: "Do not approve" }).click();
  expect((await approval.answer).approved).toBe(false);
});

it("counts a page closed without an answer as not approved", async () => {
  await ask({ kind: "other-website", from: "here.test", to: "elsewhere.test" });
  await approval.close();
  expect((await approval.answer).approved).toBe(false);
});

it("answers nobody without the secret address, from another website or under another name", async () => {
  await ask({ kind: "other-website", from: "here.test", to: "elsewhere.test" });
  const { origin, port, pathname } = new URL(approval.url);
  const body = "decision=approve";
  const headers = { "content-type": "application/x-www-form-urlencoded" };
  expect((await fetch(`${origin}/`)).status).toBe(404);
  expect((await fetch(`${origin}/guess`, { method: "POST", body, headers: { ...headers, origin } })).status).toBe(404);
  expect((await fetch(approval.url, { method: "POST", body, headers: { ...headers, origin: "https://evil.test" } })).status).toBe(403);
  expect((await fetch(approval.url, { method: "POST", body, headers })).status).toBe(403);
  const underAnotherName = await new Promise<number | undefined>((resolve, reject) => {
    const options = { host: "127.0.0.1", port, path: pathname, headers: { host: `evil.test:${port}` } };
    request(options, (res) => resolve(res.resume().statusCode)).on("error", reject).end();
  });
  expect(underAnotherName).toBe(404);
  // Still open: none of those counted as an answer.
  await page.getByRole("button", { name: "Do not approve" }).click();
  expect((await approval.answer).approved).toBe(false);
});
