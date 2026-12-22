/**
 * Check-ins and the tutorial, through the tools as a chat app calls them: an agent that does not get closer to what the
 * person asked for is paused until the person answers, and the tutorial works on the Practice site apart from the
 * person's own Workflows.
 */
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { startFixtureSite, type FixtureSite } from "@webcrawler/fixture-site";
import { openChat, refOf, type Chat } from "./chat.js";

let site: FixtureSite;
let root: string;
let chat: Chat;

beforeAll(async () => {
  site = await startFixtureSite();
});
afterAll(() => site.close());
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "wc-check-in-"));
  chat = await openChat(root, { checkInEvery: 3 });
});
afterEach(async () => {
  await chat.close();
  rmSync(root, { recursive: true, force: true });
});

const press = () => chat.call("act", { action: { kind: "press", key: "Escape" } });

describe("check-ins", () => {
  it("pause the agent until the person lets it go on, and pass on their note", async () => {
    await chat.ok("explore", { url: `${site.url}/markets`, asked: "the latest company filings" });
    for (let i = 0; i < 3; i += 1) expect((await press()).text).toContain(`(${59 - i} page actions left)`);

    chat.person.presses = "Let it go on";
    chat.person.writes = "Look under Company filings";
    const paused = await press();
    expect(paused.isError).toBe(false);
    expect(paused.text).toContain('They wrote, in their own words: "Look under Company filings"');
    expect(paused.text).toContain("The action was not done.");
    expect(chat.questions[0]).toContain("You asked for: the latest company filings");
    expect(chat.questions[0]).toContain("Pressed Escape, then on");

    chat.person.writes = undefined;
    expect((await press()).text).toContain("(56 page actions left)"); // counted from the person's answer again
  });

  it("go unnoticed while the agent makes progress", async () => {
    await chat.ok("explore", { url: `${site.url}/filings` });
    const outline = await chat.ok("start_recording", { url: `${site.url}/filings`, asked: "filings" });
    const heading = refOf(outline, /heading "Company filings"/);
    const hover = () => chat.call("act", { action: { kind: "hover", ref: heading } });
    await hover();
    await chat.ok("mark_field", { ref: heading, name: "heading" }); // progress: the count starts again
    for (let i = 0; i < 3; i += 1) expect((await hover()).text).not.toContain("Paused");
    expect(chat.questions).toHaveLength(0);
  });

  it("let the person stop the agent, which closes its window", async () => {
    await chat.ok("explore", { url: `${site.url}/markets`, asked: "filings" });
    for (let i = 0; i < 3; i += 1) await press();
    chat.person.presses = "Stop the agent";
    const stopped = await press();
    expect(stopped).toMatchObject({ isError: true, text: expect.stringContaining("The person stopped you at a check-in") });
    expect((await chat.call("look")).text).toContain("No window is open");
  });
});

describe("the tutorial", () => {
  it("runs on the Practice site, keeps its Workflows apart and deletes them at the end", async () => {
    const started = await chat.ok("start_tutorial");
    const practice = /at (http:\/\/127\.0\.0\.1:\d+)\/markets/.exec(started)?.[1];
    expect(practice).toBeDefined();

    await chat.ok("explore", { url: `${practice}/notices`, asked: "notices" });
    const outline = await chat.ok("start_recording", { url: `${practice}/notices`, asked: "notices" });
    await chat.ok("mark_field", { ref: refOf(outline, /heading "Notices"/), name: "heading" });
    await chat.ok("finish_recording");
    expect(await chat.ok("list_workflows")).toContain('"notices"');
    expect(readdirSync(root)).toEqual([]);

    expect(await chat.ok("end_tutorial")).toContain("deleted");
    expect(await chat.ok("list_workflows")).toBe("There are no Workflows yet.");
    expect((await chat.call("explore", { url: `${practice}/notices` })).isError).toBe(true); // the Practice site is gone
  });
});
