/**
 * The local demo server end to end: form validation, a recording of the practice site started from the API (driven
 * headless), the automatic check and compile, the recordings list, a full replay, and one-job-at-a-time.
 */
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FILINGS } from "@webcrawler/fixture-site";
import { driveFixtureRecording } from "../../recorder/test/drive.js";
import { startWebServer, type Job, type RecordingSummary, type WebServer } from "../src/index.js";

let server: WebServer;
let dir: string;

const post = (path: string, body: unknown) =>
  fetch(new URL(path, server.url), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const state = async () => (await (await fetch(new URL("/api/state", server.url))).json()) as { job: Job | null; recordings: RecordingSummary[]; practiceUrl: string };

async function until(cond: () => boolean | Promise<boolean>, what: string, timeoutMs = 45_000) {
  const end = Date.now() + timeoutMs;
  while (!(await cond())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}; job: ${JSON.stringify(server.job())}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "wc-web-"));
  server = await startWebServer({ port: 0, recordingsDir: dir, headless: true });
});
afterAll(async () => {
  await server.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("local web server", () => {
  it("serves the home page and an empty list", async () => {
    const html = await (await fetch(server.url)).text();
    expect(html).toContain("Start recording");
    const s = await state();
    expect(s.recordings).toEqual([]);
    expect(s.practiceUrl).toMatch(/\/markets$/);
  });

  it("rejects bad form input and non-JSON posts", async () => {
    expect((await post("/api/record", { url: "not a url", country: "GB", source: "x" })).status).toBe(400);
    expect((await post("/api/record", { url: "https://example.com", country: "Great Britain", source: "x" })).status).toBe(400);
    expect((await post("/api/record", { url: "https://example.com", source: "x".repeat(61) })).status).toBe(400);
    const form = await fetch(new URL("/api/record", server.url), { method: "POST", body: "url=https://example.com" });
    expect(form.status).toBe(415);
  });

  it("records the practice site, checks and compiles it, then replays it in full", async () => {
    const { practiceUrl } = await state();
    const start = await post("/api/record", { url: practiceUrl, country: "gb", source: "Practice site" });
    expect(start.status).toBe(202);
    // One job at a time.
    expect((await post("/api/tutorial", {})).status).toBe(409);

    await until(() => !!server.activePage(), "the recording browser");
    await driveFixtureRecording(server.activePage()!);
    await until(() => server.job()?.phase === "done" || server.job()?.phase === "failed", "the check");
    expect(server.job()).toMatchObject({ kind: "record", phase: "done" });

    const [rec] = (await state()).recordings;
    expect(rec).toMatchObject({ country: "GB", source: "Practice site", status: "finished", nextPage: true, hasFlow: true });
    expect(rec!.check).toMatchObject({ ok: true });
    expect(existsSync(join(dir, rec!.id, "flow.draft.json"))).toBe(true);

    expect((await post(`/api/recordings/${rec!.id}/replay`, {})).status).toBe(202);
    await until(() => server.job()?.kind === "replay" && server.job()?.phase !== "replaying", "the replay");
    expect(server.job()?.phase).toBe("done");
    const records = (await (await fetch(new URL(`/api/recordings/${rec!.id}/records`, server.url))).json()) as unknown[];
    expect(records).toHaveLength(FILINGS.length);
    expect((await state()).recordings[0]!.replay).toMatchObject({ records: FILINGS.length, goldenOk: true });
  });

  it("stops a recording from the toolbar (two clicks) and deletes it", async () => {
    const { practiceUrl } = await state();
    // Market and source name are optional: ZZ and the site's host.
    expect((await post("/api/record", { url: practiceUrl })).status).toBe(202);
    await until(() => !!server.activePage(), "the recording browser");
    const page = server.activePage()!;
    const stop = page.locator("#stop-rec");
    await stop.click();
    await expect.poll(() => stop.textContent()).toBe("Click again to stop");
    await stop.click();
    await until(() => server.job()?.phase === "failed", "the stop");
    expect(server.job()?.message).toMatch(/Stopped before/);

    const stopped = (await state()).recordings.find((r) => r.status === "aborted")!;
    expect(stopped).toMatchObject({ country: "ZZ", source: "127.0.0.1" });
    expect(stopped.id).toMatch(/^zz-127-0-0-1-/);
    const del = await post(`/api/recordings/${stopped.id}/delete`, {});
    expect(del.status).toBe(200);
    expect((await state()).recordings.some((r) => r.id === stopped.id)).toBe(false);
    expect(existsSync(join(dir, stopped.id))).toBe(false);
  });

  it("stops the tutorial from the toolbar", async () => {
    expect((await post("/api/tutorial", {})).status).toBe(202);
    await until(() => !!server.activePage(), "the tutorial browser");
    const stop = server.activePage()!.locator("#stop-rec");
    await expect.poll(() => stop.textContent()).toBe("Stop tutorial");
    await stop.click();
    await stop.click();
    await until(() => server.job()?.phase === "failed", "the tutorial to stop");
    expect(server.job()?.message).toMatch(/0 of 3 lessons/);
  });

  it("refuses unknown recordings", async () => {
    expect((await post("/api/recordings/..%2F..%2Fetc/replay", {})).status).toBe(404);
    expect((await fetch(new URL("/api/recordings/nope/records", server.url))).status).toBe(404);
    expect((await post("/api/recordings/nope/delete", {})).status).toBe(404);
    expect((await post("/api/focus", {})).status).toBe(409); // no window open
  });
});
