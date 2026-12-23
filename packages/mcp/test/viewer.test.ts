/** The viewer an agent opens for the person: their own page over the same Recordings, whose address the agent never gets. */
import { mkdtempSync, rmSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { openChat, refOf, type Chat } from "./chat.js";

let root: string;
let chat: Chat;
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "wc-viewer-"));
  chat = await openChat(root);
});
afterEach(async () => {
  await chat.close();
  rmSync(root, { recursive: true, force: true });
});

const listedAt = async (address: string): Promise<unknown[]> => ((await (await fetch(`${address}api/state`)).json()) as { recordings: unknown[] }).recordings;

it("shows the person's Recordings, and the tutorial's own while it runs", async () => {
  const opened = await chat.ok("open_viewer");
  expect(opened).toContain(root);
  expect(opened).not.toMatch(/https?:|127\.0\.0\.1/);
  await chat.ok("open_viewer"); // opens the same page again
  const [own] = chat.shown;
  if (!own) throw new Error("nothing was opened");
  expect(chat.shown).toEqual([own, own]);
  expect(await (await fetch(own)).text()).toContain("<h2>Recordings</h2>");

  const site = /http:\/\/127\.0\.0\.1:\d+/.exec(await chat.ok("start_tutorial"))?.[0];
  const start = { url: `${site}/notices`, asked: "notices" };
  await chat.ok("explore", start);
  const outline = await chat.ok("start_recording", start);
  await chat.ok("mark_field", { ref: refOf(outline, /heading "Notices"/), name: "heading" });
  await chat.ok("finish_recording");
  await chat.ok("open_viewer");
  const tutorial = chat.shown[2] ?? "";
  expect(await listedAt(tutorial)).toHaveLength(1);
  expect(await listedAt(own)).toHaveLength(0);
  await chat.ok("end_tutorial");
  await expect(fetch(tutorial)).rejects.toThrow();
  expect((await fetch(own)).status).toBe(200);
});

it("answers no website that points its own name at this computer", async () => {
  await chat.ok("open_viewer");
  const status = await new Promise((resolve, reject) => {
    request(`${chat.shown[0]}api/state`, { headers: { host: "evil.test" } }, (res) => resolve(res.resume().statusCode)).on("error", reject).end();
  });
  expect(status).toBe(403);
});
