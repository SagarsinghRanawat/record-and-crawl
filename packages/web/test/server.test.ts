/**
 * The local web server end to end: a Recording made outside it (as the CLI or a chat agent makes one) is listed with its
 * Unattended test, its Request identity can be changed, it replays hidden or watched, its Items are served, and it can
 * be deleted. It makes no Recordings itself.
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FILINGS, startFixtureSite, type FixtureSite } from "@webcrawler/fixture-site";
import { startRecording } from "@webcrawler/recorder";
import { createRecordingFolder, runUnattendedTest } from "@webcrawler/recordings";
import { driveFixtureRecording } from "../../recorder/test/drive.js";
import {
  startWebServer,
  type Job,
  type RecordingSummary,
  type WebServer,
} from "../src/index.js";

let server: WebServer;
let site: FixtureSite;
let dir: string;

const post = (path: string, body: unknown) =>
  fetch(new URL(path, server.url), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
const state = async () =>
  (await (await fetch(new URL("/api/state", server.url))).json()) as {
    job: Job | null;
    recordings: RecordingSummary[];
  };

async function until(
  cond: () => boolean | Promise<boolean>,
  what: string,
  timeoutMs = 45_000,
) {
  const end = Date.now() + timeoutMs;
  while (!(await cond())) {
    if (Date.now() > end)
      throw new Error(
        `timed out waiting for ${what}; job: ${JSON.stringify(server.job())}`,
      );
    await new Promise((r) => setTimeout(r, 100));
  }
}

const identity = {
  userAgent: "Example Research research@example.com",
  headers: { From: "research@example.com" },
};

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "wc-web-"));
  site = await startFixtureSite();
  server = await startWebServer({ port: 0, recordingsDir: dir, headless: true });
  const url = `${site.url}/markets`;
  const folder = createRecordingFolder(dir, { url, market: "gb", source: "Practice site", schema: "filings" });
  const session = await startRecording({ url, outDir: folder.dir, headless: true, openToolbarForTests: true, schema: "filings", request: identity });
  await driveFixtureRecording(session.page);
  await session.finished;
  await runUnattendedTest(folder, { headless: true });
});
afterAll(async () => {
  await server.close();
  await site.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("local web server", () => {
  it("serves the home page, and starts no Recording or tutorial", async () => {
    const home = await fetch(server.url);
    expect(home.status).toBe(200);
    expect(await home.text()).toContain("Make a Recording");
    for (const path of ["/api/record", "/api/tutorial", "/api/focus"]) expect((await post(path, {})).status).toBe(404);
    expect((await post("/api/stop", {})).status).toBe(409); // nothing running
  });

  it("lists a Recording made elsewhere, changes what it sends, and replays it in full", async () => {
    const [rec] = (await state()).recordings;
    expect(rec).toMatchObject({
      country: "GB",
      source: "Practice site",
      status: "finished",
      nextPage: true,
      hasWorkflow: true,
      hasFlow: true,
      request: identity,
    });
    expect(rec!.check).toMatchObject({ ok: true });
    const flowFile = join(dir, rec!.id, "flow.draft.json");
    expect(
      (JSON.parse(readFileSync(flowFile, "utf8")) as { request: unknown })
        .request,
    ).toEqual(identity);
    // Edit it afterwards: change, refuse a credential, then clear.
    const edited = await post(`/api/recordings/${rec!.id}/request`, {
      userAgent: "Other Bot bot@example.com",
      headers: "",
    });
    expect(((await edited.json()) as RecordingSummary).request).toEqual({
      userAgent: "Other Bot bot@example.com",
    });
    expect(
      (
        await post(`/api/recordings/${rec!.id}/request`, {
          headers: "Authorization: Bearer x",
        })
      ).status,
    ).toBe(400);
    expect((await post(`/api/recordings/${rec!.id}/request`, {})).status).toBe(
      200,
    );
    expect(
      (JSON.parse(readFileSync(flowFile, "utf8")) as { request?: unknown })
        .request,
    ).toBeUndefined();

    expect((await post(`/api/recordings/${rec!.id}/replay`, {})).status).toBe(
      202,
    );
    await until(
      () =>
        server.job()?.kind === "replay" && server.job()?.phase !== "replaying",
      "the replay",
    );
    expect(server.job()?.phase).toBe("done");
    // The same words as the CLI's Replay.
    expect(server.job()!.message.split("\n")).toEqual([
      expect.stringMatching(
        new RegExp(`^${FILINGS.length} Items from 3 pages in \\d+\\.\\d s$`),
      ),
      expect.stringMatching(/^Ended: Reached the last page \(.+\)\.$/),
      "✓ your 2 marked Items match",
    ]);
    const records = (await (
      await fetch(new URL(`/api/recordings/${rec!.id}/records`, server.url))
    ).json()) as unknown[];
    expect(records).toHaveLength(FILINGS.length);
    expect((await state()).recordings[0]!.replay).toMatchObject({
      records: FILINGS.length,
      goldenOk: true,
    });

    // A watched replay (headless in tests) can be stopped part-way.
    expect(
      (await post(`/api/recordings/${rec!.id}/replay`, { watch: true })).status,
    ).toBe(202);
    expect((await post("/api/stop", {})).status).toBe(202);
    await until(
      () => server.job()?.phase !== "replaying",
      "the stopped replay",
    );
    expect(server.job()).toMatchObject({ kind: "replay" });
    expect(server.job()?.phase).not.toBe("failed");
  });


  it("deletes a Recording", async () => {
    const [rec] = (await state()).recordings;
    const copy = `${rec!.id}-copy`;
    cpSync(join(dir, rec!.id), join(dir, copy), { recursive: true });
    expect((await state()).recordings.some((r) => r.id === copy)).toBe(true);
    expect((await post(`/api/recordings/${copy}/delete`, {})).status).toBe(200);
    expect((await state()).recordings.some((r) => r.id === copy)).toBe(false);
    expect(existsSync(join(dir, copy))).toBe(false);
  });

  it("refuses unknown recordings", async () => {
    expect(
      (await post("/api/recordings/..%2F..%2Fetc/replay", {})).status,
    ).toBe(404);
    expect(
      (await fetch(new URL("/api/recordings/nope/records", server.url))).status,
    ).toBe(404);
    expect((await post("/api/recordings/nope/delete", {})).status).toBe(404);
  });

  it("answers 400 to an address with a malformed percent-escape", async () => {
    for (const action of ["replay", "request", "delete"]) {
      const res = await post(`/api/recordings/%ZZ/${action}`, {});
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toMatch(
        /address/i,
      );
    }
    expect(
      (await fetch(new URL("/api/recordings/%E0%A4%A/records", server.url)))
        .status,
    ).toBe(400);
  });

  it("lists a folder whose Recording file is corrupt as a broken entry that says why", async () => {
    const broken = join(dir, "broken-folder");
    mkdirSync(broken);
    writeFileSync(join(broken, "bundle.json"), "{ not json");
    try {
      const entry = (await state()).recordings.find((r) => r.id === "broken-folder");
      expect(entry).toBeDefined();
      expect(entry!.broken).toBe(true);
      expect(entry!.problems?.join(" ")).toMatch(/bundle.json/);
      expect(entry!.hasWorkflow).toBe(false);
    } finally {
      rmSync(broken, { recursive: true, force: true });
    }
  });
});
