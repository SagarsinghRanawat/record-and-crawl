import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "playwright";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { startFixtureSite, type FixtureSite } from "@webcrawler/fixture-site";
import { startRecording, type RecordingOptions, type RecordingSession } from "../src/index.js";

let site: FixtureSite;
let dir: string;
let session: RecordingSession;
let folders = 0;
beforeAll(async () => {
  site = await startFixtureSite();
  dir = mkdtempSync(join(tmpdir(), "wc-hostile-"));
});
afterEach(async () => {
  await session.stop();
});
afterAll(async () => {
  await site.close();
  rmSync(dir, { recursive: true, force: true });
});

async function record(path: string, more: Partial<RecordingOptions> = {}): Promise<RecordingSession> {
  folders += 1;
  session = await startRecording({ url: `${site.url}${path}`, outDir: join(dir, String(folders)), headless: true, ...more });
  return session;
}

interface Attack {
  leaks: string[];
  calls: string[];
  found: string[];
}
/** What the page's scripts managed, after they have had time to try again. */
async function attackOn(page: Page): Promise<Attack> {
  await page.waitForTimeout(250);
  return page.evaluate(() => (window as unknown as { attack: Attack }).attack);
}
const NOTHING: Attack = { leaks: [], calls: [], found: [] };

const LIST = { kind: "list", targets: [".notice:nth-child(1) .title", ".notice:nth-child(2) .title"] } as const;
const TITLE = { kind: "field", target: ".notice:nth-child(1) .title", field: "title" } as const;
const DATE = { kind: "field", target: ".notice:nth-child(1) time", field: "date" } as const;
const NEXT = { kind: "nextPage", target: "a.next" } as const;

it("keeps every attack of a hostile website out while an agent's real marks work", async () => {
  const { page } = await record("/hostile-notices");
  expect(await session.mark(LIST)).toEqual({ ok: true, count: 4 });
  expect(await session.mark(TITLE)).toEqual({ ok: true, values: ["Trading notice 1", "Trading notice 2"] });
  expect(await session.mark(DATE)).toEqual({ ok: true, values: ["2026-11-28", "2026-11-27"] });
  expect(await session.mark(NEXT)).toEqual({ ok: true, leadsTo: `${site.url}/hostile-notices?page=2` });

  expect(await attackOn(page)).toEqual(NOTHING);
  const { annotations, actions, viewport, status } = await session.current();
  expect(status).toBe("aborted"); // still running: the page could not finish it
  expect(annotations.fields.map((f) => f.field)).toEqual(["title", "date"]);
  expect(annotations.nextPage?.leadsTo).toBe(`${site.url}/hostile-notices?page=2`);
  expect(actions.map((a) => a.step.type)).toEqual(["navigate"]); // none of its made-up clicks
  expect(viewport).toEqual({ width: 1280, height: 800 });
});

it("keeps a person's clicks on the toolbar working on a hostile website, and its made-up clicks out of the marks", async () => {
  const { page } = await record("/hostile-notices", { openToolbarForTests: true });
  await page.locator('button[data-mode="list"]').click();
  await page.locator(".notice .title").nth(0).click();
  await page.waitForTimeout(150); // its scripts click other things meanwhile
  await page.locator(".notice .title").nth(1).click();
  await page.locator(".notice .title").nth(0).click();
  await page.locator("#field-key").fill("title");
  await page.locator("#save-field").click();
  await page.locator("#marks td").filter({ hasText: "Trading notice 2" }).waitFor();
  const { annotations } = await session.current();
  expect(annotations.list?.count).toBe(4);
  expect(annotations.fields.map((f) => [f.field, f.rawValue, f.otherItemRawValue])).toEqual([["title", "Trading notice 1", "Trading notice 2"]]);
});

it("protects a pop-up and a frame the same way, and follows the page to another website", async () => {
  const { page } = await record("/hostile-notices");
  const [popup] = await Promise.all([page.context().waitForEvent("page"), page.locator("#open-popup").click()]);
  await popup.waitForLoadState();
  expect(await attackOn(popup)).toEqual(NOTHING);
  expect(await session.mark(LIST, popup)).toEqual({ ok: true, count: 4 });
  expect(await attackOn(popup)).toEqual(NOTHING);
  expect(await attackOn(page)).toEqual(NOTHING);
  const frame = page.frames().find((f) => f.url().endsWith("/markup"))!;
  expect(await frame.evaluate(() => Object.getOwnPropertyNames(window).filter((n) => n.startsWith("__wc")))).toEqual([]);

  await page.goto(`${site.url.replace("127.0.0.1", "localhost")}/hostile-notices`);
  expect(await session.mark(LIST)).toEqual({ ok: true, count: 4 });
  expect(await attackOn(page)).toEqual(NOTHING);
});

it("refuses an agent's mark on something a person could not see, or that is not one element", async () => {
  await record("/hostile-notices");
  const reasonFor = async (target: string) => {
    const result = await session.mark({ kind: "field", target, field: "value" });
    return result.ok ? "kept" : result.reason;
  };
  expect(await reasonFor(".notice:nth-child(1) .secret")).toContain("it is hidden");
  expect(await reasonFor(".see-through")).toContain("it is hidden");
  expect(await reasonFor(".off-screen")).toContain("outside the part of the page that can be seen");
  expect(await reasonFor(".under")).toContain("something else on the page covers it");
  expect(await reasonFor(".no-such-thing")).toContain("matches 0 elements");
  expect(await reasonFor(".notice")).toContain("matches 4 elements");
  expect(await reasonFor("##")).toContain("not a valid CSS selector");
  expect(await reasonFor("#__wc-overlay-host")).toContain("toolbar cannot be marked");
  expect((await session.current()).annotations.fields).toEqual([]);
});

it("refuses a key or an attribute the toolbar would not offer", async () => {
  await record("/hostile-notices");
  expect(await session.mark({ ...TITLE, field: "Not A Key" })).toMatchObject({ ok: false, reason: expect.stringContaining("Give this value a key") });
  expect(await session.mark({ ...TITLE, read: "href" })).toMatchObject({ ok: false, reason: expect.stringContaining("no “href” attribute") });
});

it("refuses a value that changes between marking it and reading it back", async () => {
  const { page } = await record("/hostile-notices");
  await page.evaluate(() => {
    const title = document.querySelector(".notice .title")!;
    let n = 0;
    // Again and again without a pause: a timer can be slower than the two readings.
    const until = Date.now() + 5_000; // then let the page close
    const next = new MessageChannel();
    next.port1.onmessage = () => {
      title.textContent = `Swapped ${(n += 1)}`;
      if (Date.now() < until) next.port2.postMessage(null);
    };
    next.port2.postMessage(null);
  });
  expect(await session.mark(TITLE)).toMatchObject({ ok: false, reason: expect.stringContaining("changed while it was being marked") });
  expect((await session.current()).annotations.fields).toEqual([]);
});

it("keeps a Next-page control on the same website unless the person approves the other one", async () => {
  const asked: { from: string; to: string }[] = [];
  let answer = false;
  await record("/hostile-notices", {
    approveOtherWebsite: async (move) => {
      asked.push(move);
      return answer;
    },
  });
  const here = new URL(site.url).host;
  const other = here.replace("127.0.0.1", "localhost");
  for (const target of ["a.partner", ".partner-button"]) {
    expect(await session.mark({ kind: "nextPage", target })).toMatchObject({ ok: false, reason: expect.stringContaining(`another website (${other})`) });
  }
  expect((await session.current()).annotations.nextPage).toBeNull();
  expect(asked).toEqual([{ from: here, to: other }, { from: here, to: other }]);

  answer = true;
  expect(await session.mark({ kind: "nextPage", target: "a.partner" })).toEqual({ ok: true, leadsTo: `http://${other}/hostile-notices?page=2` });
  // A button that only the page's script understands: nobody can say where it leads, so the mark says so.
  expect(await session.mark({ kind: "nextPage", target: ".script-next" })).toEqual({ ok: true, leadsTo: null });
  expect(asked).toHaveLength(3);
});

it("refuses another website when nobody can be asked", async () => {
  await record("/hostile-notices");
  expect(await session.mark({ kind: "nextPage", target: "a.partner" })).toMatchObject({ ok: false });
  expect((await session.current()).annotations.nextPage).toBeNull();
});

it("saves an agent's marks exactly as a person's clicks would", async () => {
  const marksOf = async () => {
    const { annotations } = await session.current();
    // Only the moment each was made, and the ids made from it, differ.
    return JSON.parse(JSON.stringify(annotations, (key, value: unknown) => (key === "at" || key === "id" || key === "bbox" ? undefined : value))) as unknown;
  };
  const { page } = await record("/notices", { openToolbarForTests: true });
  const cards = page.locator(".notice");
  await page.locator('button[data-mode="list"]').click();
  await cards.nth(0).locator("h3").click();
  await cards.nth(1).locator("h3").click();
  for (const [target, key] of [["h3", "title"], ["time", "date"], ["a.download", "document"]] as const) {
    await cards.nth(0).locator(target).click();
    await page.locator("#field-key").fill(key);
    await page.locator("#save-field").click();
    await page.locator("#marks td").filter({ hasText: key }).first().waitFor();
  }
  const byPerson = await marksOf();
  await session.stop();

  await record("/notices");
  const card = (n: number, inside: string) => `.notice:nth-child(${n}) ${inside}`;
  await session.mark({ kind: "list", targets: [card(1, "h3"), card(2, "h3")] });
  await session.mark({ kind: "field", target: card(1, "h3"), field: "title" });
  await session.mark({ kind: "field", target: card(1, "time"), field: "date" });
  await session.mark({ kind: "field", target: card(1, "a.download"), field: "document" });
  expect(await marksOf()).toEqual(byPerson);
});
