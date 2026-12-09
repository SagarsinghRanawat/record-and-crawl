/**
 * The local demo server end to end: form validation, a recording of the practice site started from the API (driven
 * headless), the automatic check and compile, the recordings list, a full replay, and one-job-at-a-time.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FILINGS } from "@webcrawler/fixture-site";
import { driveFixtureRecording } from "../../recorder/test/drive.js";
import {
  startWebServer,
  type Job,
  type RecordingSummary,
  type WebServer,
} from "../src/index.js";

let server: WebServer;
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
    practiceUrl: string;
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

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "wc-web-"));
  server = await startWebServer({
    port: 0,
    recordingsDir: dir,
    headless: true,
    openToolbarForTests: true,
  });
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
    expect(
      (
        await post("/api/record", {
          url: "not a url",
          country: "GB",
          source: "x",
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await post("/api/record", {
          url: "https://example.com",
          country: "Great Britain",
          source: "x",
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await post("/api/record", {
          url: "https://example.com",
          source: "x".repeat(61),
        })
      ).status,
    ).toBe(400);
    const cookie = await post("/api/record", {
      url: "https://example.com",
      headers: "Cookie: session=1",
    });
    expect(cookie.status).toBe(400);
    expect(((await cookie.json()) as { error: string }).error).toMatch(
      /no passwords, tokens or cookies/,
    );
    const form = await fetch(new URL("/api/record", server.url), {
      method: "POST",
      body: "url=https://example.com",
    });
    expect(form.status).toBe(415);
  });

  it("records the practice site, checks and compiles it, then replays it in full", async () => {
    const { practiceUrl } = await state();
    const start = await post("/api/record", {
      url: practiceUrl,
      country: "gb",
      source: "Practice site",
      schema: "filings",
      userAgent: "Example Research research@example.com",
      headers: "From: research@example.com",
    });
    expect(start.status).toBe(202);
    // One job at a time.
    expect((await post("/api/tutorial", {})).status).toBe(409);

    await until(() => !!server.activePage(), "the recording browser");
    await driveFixtureRecording(server.activePage()!);
    await until(
      () => server.job()?.phase === "done" || server.job()?.phase === "failed",
      "the check",
    );
    expect(server.job()).toMatchObject({ kind: "record", phase: "done" });
    // The same words as the CLI's Unattended test (describeReplay in the recordings package).
    expect(server.job()!.message.split("\n")).toEqual(
      expect.arrayContaining([
        "Recorded. The Unattended test replayed it on its own:",
        expect.stringMatching(/^20\+ Items from 2 pages in \d+\.\d s$/),
        "Ended: Stopped at the 20-Item limit; there may be more.",
        "✓ your 2 marked Items match",
        "Ran in a hidden browser. A hidden Replay (Replay all, scheduled Replays) may still be refused by sites that block hidden browsers: try Replay all once, and use Watch replay if it fails.",
      ]),
    );

    const [rec] = (await state()).recordings;
    expect(rec).toMatchObject({
      country: "GB",
      source: "Practice site",
      status: "finished",
      nextPage: true,
      hasWorkflow: true,
      hasFlow: true,
    });
    expect(rec!.check).toMatchObject({ ok: true });
    expect(existsSync(join(dir, rec!.id, "flow.draft.json"))).toBe(true);

    // The identity reaches the draft flow, so every replay (and later, every scheduled run) sends it.
    const identity = {
      userAgent: "Example Research research@example.com",
      headers: { From: "research@example.com" },
    };
    expect(rec!.request).toEqual(identity);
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

  it("custom keys: a list with user-named keys and a file link, deduped on all values", async () => {
    const notices = new URL("/notices", (await state()).practiceUrl).toString();
    expect(
      (await post("/api/record", { url: notices, source: "Notices" })).status,
    ).toBe(202);
    await until(() => !!server.activePage(), "the recording browser");
    const page = server.activePage()!;
    const cards = page.locator("article.notice");
    await page.locator('button[data-mode="list"]').click();
    await cards.nth(0).locator("h3").click();
    await cards.nth(1).locator("h3").click();
    const mark = async (
      target: ReturnType<typeof page.locator>,
      key: string | null,
      attribute?: string,
      file = false,
    ) => {
      await target.click();
      if (attribute !== undefined)
        await page.locator("#field-attr").selectOption(attribute);
      if (key !== null) await page.locator("#field-key").fill(key);
      if (file) await page.locator("#field-file").check();
      await page.locator("#save-field").click();
    };
    // The key box suggests a name from the element (class "notice-title" → notice_title).
    await cards.nth(0).locator("h3").click();
    await expect
      .poll(() => page.locator("#field-key").inputValue())
      .toBe("notice_title");
    await page.locator("#cancel-field").click();
    await mark(cards.nth(0).locator("h3"), "headline", "");
    await mark(cards.nth(0).locator("time"), "published", "datetime");
    await mark(cards.nth(0).locator("a.download"), "pdf", "href", true);
    await mark(cards.nth(0).locator("a.download"), "run_id", ""); // reserved: refused
    await expect
      .poll(() => page.locator("#status").textContent())
      .toMatch(/added to every Item/);
    await page.locator("#cancel-field").click();
    await page.locator("#finish").click();
    await until(
      () => server.job()?.phase === "done" || server.job()?.phase === "failed",
      "the check",
    );
    expect(server.job()?.phase).toBe("done");

    const rec = (await state()).recordings.find((r) => r.source === "Notices")!;
    expect(rec).toMatchObject({
      schema: "custom",
      fields: ["headline", "published", "pdf"],
      check: { ok: true, records: 6 },
    });
    const flow = JSON.parse(
      readFileSync(join(dir, rec.id, "flow.draft.json"), "utf8"),
    ) as { target: Record<string, unknown> };
    expect(flow.target.schema).toBe("custom");
    expect(flow.target.dedupeKey).toBeUndefined();
    expect(JSON.stringify(flow)).toContain('"type":"download","field":"pdf"');
  });

  it("custom keys: a page that is not a list gives one Item", async () => {
    const notices = new URL("/notices", (await state()).practiceUrl).toString();
    expect(
      (await post("/api/record", { url: notices, source: "One page" })).status,
    ).toBe(202);
    await until(() => !!server.activePage(), "the recording browser");
    const page = server.activePage()!;
    await page.locator('button[data-mode="field"]').click();
    for (const [sel, key] of [
      ["h1", "page_title"],
      ["footer p", "summary"],
    ] as const) {
      await page.locator(sel).click();
      await page.locator("#field-key").fill(key);
      await page.locator("#save-field").click();
    }
    await page.locator("#finish").click();
    await until(
      () => server.job()?.phase === "done" || server.job()?.phase === "failed",
      "the check",
    );
    expect(server.job()?.phase).toBe("done");
    const rec = (await state()).recordings.find(
      (r) => r.source === "One page",
    )!;
    const records = (await (
      await fetch(new URL(`/api/recordings/${rec.id}/records`, server.url))
    ).json()) as Record<string, string>[];
    expect(records).toEqual([{ page_title: "Notices", summary: "6 notices" }]);
    const items = (await (
      await fetch(new URL(`/api/recordings/${rec.id}/items`, server.url))
    ).json()) as Record<string, string>[];
    expect(items).toEqual(records);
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

    const stopped = (await state()).recordings.find(
      (r) => r.status === "aborted",
    )!;
    expect(stopped).toMatchObject({ country: "ZZ", source: "127.0.0.1" });
    expect(stopped.id).toMatch(/^zz-127-0-0-1-/);
    const del = await post(`/api/recordings/${stopped.id}/delete`, {});
    expect(del.status).toBe(200);
    expect((await state()).recordings.some((r) => r.id === stopped.id)).toBe(
      false,
    );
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

  it("the Stop button ends a Recording and the tutorial; with nothing running it is refused", async () => {
    const { practiceUrl } = await state();
    expect(
      (
        await post("/api/record", {
          url: practiceUrl,
          source: "Stopped from home",
        })
      ).status,
    ).toBe(202);
    await until(() => !!server.activePage(), "the recording browser");
    expect((await post("/api/stop", {})).status).toBe(202);
    await until(
      () => server.job()?.phase === "failed",
      "the stopped Recording",
    );
    expect(server.job()).toMatchObject({ kind: "record" });
    expect(server.job()?.message).toMatch(/Stopped before/);
    await until(() => !server.activePage(), "the recording browser to close");

    expect((await post("/api/tutorial", {})).status).toBe(202);
    await until(() => !!server.activePage(), "the tutorial browser");
    expect((await post("/api/stop", {})).status).toBe(202);
    await until(() => server.job()?.phase === "failed", "the stopped tutorial");
    expect(server.job()).toMatchObject({ kind: "tutorial" });
    expect(server.job()?.message).toMatch(/Tutorial stopped/);

    expect((await post("/api/stop", {})).status).toBe(409);
  });

  it("refuses unknown recordings", async () => {
    expect(
      (await post("/api/recordings/..%2F..%2Fetc/replay", {})).status,
    ).toBe(404);
    expect(
      (await fetch(new URL("/api/recordings/nope/records", server.url))).status,
    ).toBe(404);
    expect((await post("/api/recordings/nope/delete", {})).status).toBe(404);
    expect((await post("/api/focus", {})).status).toBe(409); // no window open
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
