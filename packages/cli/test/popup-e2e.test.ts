/**
 * A survey pop-up that a site shows on some visits only (sec.gov's survey invite). The person closes it while
 * recording; a Replay closes it when it appears and goes on without it when it does not.
 * Recorded with the real toolbar on the Practice site, compiled, and replayed.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Browser } from "playwright";
import { compileDraft } from "@webcrawler/compiler";
import type { Workflow, WorkflowStep } from "@webcrawler/dsl";
import { startFixtureSite, SURVEY_NOTICES, type FixtureSite } from "@webcrawler/fixture-site";
import { launchBrowser, replayWorkflow, type ReplayEvent } from "@webcrawler/executor";
import { startRecording } from "@webcrawler/recorder";

let site: FixtureSite;
let dir: string;
let browser: Browser;
let workflow: Workflow;

const steps = (w: Workflow): WorkflowStep[] => w.strategies[0]!.steps;
/** The same Workflow, opening the page with or without the survey. */
function opening(survey: boolean): Workflow {
  const w = structuredClone(workflow);
  for (const s of steps(w)) if (s.type === "navigate") s.url = `${site.url}/survey-notices${survey ? "?survey=1" : ""}`;
  return w;
}

beforeAll(async () => {
  site = await startFixtureSite();
  dir = mkdtempSync(join(tmpdir(), "wc-popup-"));
  browser = await launchBrowser();
  const session = await startRecording({ url: `${site.url}/survey-notices?survey=1`, outDir: join(dir, "rec"), headless: true, openToolbarForTests: true, schema: "custom" });
  const { page } = session;
  await page.locator("#survey-close").click();
  await page.locator("#survey").waitFor({ state: "detached" });
  await vi.waitFor(async () => expect((await session.current()).actions.some((a) => a.step.type === "click")).toBe(true));
  await page.locator('button[data-mode="list"]').click();
  await page.locator("li.notice").nth(0).click();
  await page.locator("li.notice").nth(1).click();
  await page.locator("#status", { hasText: "List marked" }).waitFor();
  await page.locator("li.notice").nth(0).click();
  await page.locator("#field-key").fill("notice");
  await page.locator("#save-field").click();
  await vi.waitFor(async () => expect((await session.current()).annotations.fields.map((x) => x.field)).toContain("notice"));
  await page.locator("#finish").click();
  const { recording } = await session.finished;
  workflow = compileDraft(recording, { country: "GB", sourceName: "Practice site" }).workflow as unknown as Workflow;
}, 120_000);
afterAll(async () => {
  await browser.close();
  await site.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("a pop-up the site shows on some visits only", () => {
  it("the click that closed it becomes optional, with no wait for the pop-up", () => {
    const clicks = steps(workflow).filter((s) => s.type === "click");
    expect(clicks).toHaveLength(1);
    expect(clicks[0]).toMatchObject({ optional: true });
    expect(steps(workflow).filter((s) => s.type === "waitForElement" && s.id.startsWith("wait-") && s.id !== "wait-list")).toHaveLength(0);
  });

  it("is closed when it appears", async () => {
    const events: ReplayEvent[] = [];
    const r = await replayWorkflow(opening(true), { browser, onEvent: (e) => events.push(e) });
    expect(r.items.map((i) => i.notice)).toEqual(SURVEY_NOTICES);
    expect(events.some((e) => e.type === "skipped")).toBe(false);
  });

  it("is skipped when it does not appear, and the Replay goes on", async () => {
    const events: ReplayEvent[] = [];
    const started = Date.now();
    const r = await replayWorkflow(opening(false), { browser, onEvent: (e) => events.push(e) });
    expect(r.items.map((i) => i.notice)).toEqual(SURVEY_NOTICES);
    expect(events).toContainEqual(expect.objectContaining({ type: "skipped", stepType: "click", reason: "the pop-up did not appear" }));
    expect(Date.now() - started).toBeLessThan(20_000);
  });

  it("a later failure names the skipped pop-up", async () => {
    const w = opening(false);
    for (const s of steps(w)) if (s.type === "waitForElement" && s.id === "wait-list") { s.selectors = [["li.not-there"]]; s.timeout = 1000; }
    await expect(replayWorkflow(w, { browser })).rejects.toThrow(/A pop-up did not appear this time and was skipped/);
  });
});
