/**
 * The Recording folder through the package's interface: a real Recording made on the Practice site, then opened and
 * listed, including a folder named the CLI's old way and folders whose files are corrupt.
 */
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { compileDraft } from "@webcrawler/compiler";
import { startFixtureSite, type FixtureSite } from "@webcrawler/fixture-site";
import { startRecording } from "@webcrawler/recorder";
import { driveFixtureRecording } from "../../recorder/test/drive.js";
import {
  createRecordingFolder,
  findRecording,
  listRecordings,
  openRecordingFolder,
  RecordingFolderError,
  type Recording,
  type RecordingFolder,
} from "../src/index.js";

let site: FixtureSite;
let root: string;
let folder: RecordingFolder;
let recording: Recording;

beforeAll(async () => {
  site = await startFixtureSite();
  root = mkdtempSync(join(tmpdir(), "wc-recordings-"));
  const url = `${site.url}/markets`;
  folder = createRecordingFolder(root, { url, market: "gb", source: "Practice Site", schema: "filings" });
  const session = await startRecording({ url, outDir: folder.dir, headless: true, openToolbarForTests: true, schema: "filings" });
  await driveFixtureRecording(session.page);
  ({ recording } = await session.finished);
});
afterAll(async () => {
  await site.close();
  rmSync(root, { recursive: true, force: true });
});

describe("Recording folder", () => {
  it("names a new folder <market>-<source>-<time>", () => {
    expect(folder.id).toMatch(/^gb-practice-site-\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}$/);
    expect(folder.dir).toBe(join(root, folder.id));
  });

  it("opens the Recording and the metadata the form gave", () => {
    const opened = openRecordingFolder(folder.dir);
    expect(opened.recording()).toEqual(recording);
    expect(opened.metadata()).toMatchObject({ url: `${site.url}/markets`, country: "GB", source: "Practice Site", schema: "filings" });
  });

  it("lists it", () => {
    const [entry, ...rest] = listRecordings(root);
    expect(rest).toEqual([]);
    expect(entry).toMatchObject({ id: folder.id, problems: [] });
    expect(entry!.recording).toEqual(recording);
  });

  it("still opens and lists a folder named the CLI's old way, without metadata", () => {
    const other = mkdtempSync(join(tmpdir(), "wc-recordings-old-"));
    try {
      const old = copy(folder, other, "127-0-0-1-2026-11-30T09-15-00-000Z");
      rmSync(join(old, "meta.json"));
      const opened = openRecordingFolder(old);
      expect(opened.id).toBe("127-0-0-1-2026-11-30T09-15-00-000Z");
      expect(opened.recording()).toEqual(recording);
      expect(opened.metadata()).toBeUndefined();
      const [entry, ...rest] = listRecordings(other);
      expect(rest).toEqual([]);
      expect(entry).toMatchObject({ id: "127-0-0-1-2026-11-30T09-15-00-000Z", problems: [] });
      expect(entry!.recording).toEqual(recording);
      expect(entry!.metadata).toBeUndefined();
      expect(findRecording(other, "127-0-0-1-2026-11-30T09-15-00-000Z")?.dir).toBe(old);
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  });

  it("keeps the result of the Unattended test", () => {
    withCopy((copy) => {
      const result = { ok: true, records: 50, pages: 2, capped: true, warnings: ["a warning"] };
      copy.saveUnattendedTest(result);
      expect(openRecordingFolder(copy.dir).unattendedTest()).toEqual(result);
      expect(listRecordings(dirname(copy.dir))[0]).toMatchObject({ unattendedTest: result, problems: [] });
    });
  });

  it("reports a corrupt result file instead of dropping it", () => {
    withCopy((copy) => {
      writeFileSync(join(copy.dir, "check.json"), "{ not json");
      expect(() => copy.unattendedTest()).toThrow(RecordingFolderError);
      expect(() => copy.unattendedTest()).toThrow(/check\.json/);
      const [entry] = listRecordings(dirname(copy.dir));
      expect(entry!.recording).toEqual(recording);
      expect(entry!.unattendedTest).toBeUndefined();
      expect(entry!.problems).toEqual([expect.stringMatching(/check\.json .*cannot be read/)]);
    });
  });

  it("keeps the Workflow, and refuses to save one that does not match its format", () => {
    withCopy((copy) => {
      expect(copy.workflow()).toBeUndefined();
      const { workflow: flow } = compileDraft(recording, { country: "GB", sourceName: "Practice Site" });
      copy.saveWorkflow(flow);
      const saved = copy.workflow();
      expect(saved).toMatchObject({ flowId: flow.flowId, source: { country: "GB", name: "Practice Site" } });
      expect(listRecordings(dirname(copy.dir))[0]!.workflow).toEqual(saved);

      expect(() => copy.saveWorkflow({ ...flow, strategies: [] })).toThrow(RecordingFolderError);
      expect(copy.workflow()).toEqual(saved);
    });
  });

  it("keeps the last Replay and its Items, and refuses Items that are not text", () => {
    withCopy((copy) => {
      expect(copy.items()).toEqual([]);
      const replay = { records: 2, pages: 1, ended: "Done.", warnings: [], durationMs: 1200, goldenOk: true, at: "2026-12-08T10:00:00.000Z" };
      const items = [{ title: "A", filing_date: null }, { title: "B", filing_date: "2026-12-01" }];
      copy.saveReplay(replay);
      copy.saveItems(items);
      expect(copy.replay()).toEqual(replay);
      expect(copy.items()).toEqual(items);
      expect(listRecordings(dirname(copy.dir))[0]).toMatchObject({ replay, problems: [] });

      expect(() => copy.saveItems([{ title: 1 }] as never)).toThrow(RecordingFolderError);
      expect(copy.items()).toEqual(items);
    });
  });

  it("keeps a Request identity through set, read and recompile", () => {
    withCopy((copy) => {
      copy.saveWorkflow(compileDraft(recording, { country: "GB", sourceName: "Practice Site" }).workflow);
      const identity = { userAgent: "ExampleResearch/1.0 (ops@example.org)", headers: { From: "ops@example.org" } };
      copy.setRequestIdentity(identity);

      const reopened = openRecordingFolder(copy.dir);
      expect(reopened.requestIdentity()).toEqual(identity);
      expect(reopened.workflow()!.request).toEqual(identity);
      expect(listRecordings(dirname(copy.dir))[0]!.request).toEqual(identity);
      expect(compileDraft(reopened.recording(), { country: "GB", sourceName: "Practice Site" }).workflow.request).toEqual(identity);
    });
  });

  it.each([
    ["a cookie", { headers: { Cookie: "session=abc" } }],
    ["a password", { headers: { Authorization: "Basic dXNlcjpwYXNz" } }],
    ["a User-Agent given as a header", { headers: { "User-Agent": "ExampleResearch/1.0" } }],
    ["a header value on two lines", { headers: { From: "a\r\nCookie: x" } }],
  ])("refuses %s, leaving the Workflow and the Recording untouched", (_, identity) => {
    withCopy((copy) => {
      copy.saveWorkflow(compileDraft(recording, { country: "GB", sourceName: "Practice Site" }).workflow);
      copy.setRequestIdentity({ userAgent: "ExampleResearch/1.0 (ops@example.org)" });
      const before = files(copy);
      expect(() => copy.setRequestIdentity(identity)).toThrow(RecordingFolderError);
      expect(files(copy)).toEqual(before);
    });
  });

  it("refuses a cookie in a folder without a Workflow, leaving the Recording untouched", () => {
    withCopy((copy) => {
      const before = files(copy);
      expect(() => copy.setRequestIdentity({ headers: { Cookie: "session=abc" } })).toThrow(/Cookie/);
      expect(files(copy)).toEqual(before);
    });
  });

  it("keeps an identity in a folder without a Workflow, for its first compile", () => {
    withCopy((copy) => {
      copy.setRequestIdentity({ userAgent: "ExampleResearch/1.0 (ops@example.org)" });
      expect(copy.workflow()).toBeUndefined();
      expect(copy.requestIdentity()).toEqual({ userAgent: "ExampleResearch/1.0 (ops@example.org)" });
      expect(compileDraft(copy.recording(), { country: "GB", sourceName: "Practice Site" }).workflow.request).toEqual({ userAgent: "ExampleResearch/1.0 (ops@example.org)" });
    });
  });

  it("removes the identity from both copies", () => {
    withCopy((copy) => {
      copy.saveWorkflow(compileDraft(recording, { country: "GB", sourceName: "Practice Site" }).workflow);
      copy.setRequestIdentity({ headers: { From: "ops@example.org" } });
      copy.setRequestIdentity(undefined);
      expect(copy.requestIdentity()).toBeUndefined();
      expect(copy.workflow()!.request).toBeUndefined();
      expect(copy.recording().request).toBeUndefined();
      expect(listRecordings(dirname(copy.dir))[0]!.request).toBeUndefined();
    });
  });

  describe("listing again", () => {
    it("does not re-read a folder whose files have not changed", () => {
      withCopy((copy) => {
        const root = dirname(copy.dir);
        const [first] = listRecordings(root);
        const [second] = listRecordings(root);
        expect(second).toBe(first);
      });
    });

    it("reads a folder again when one of its files was changed by hand", () => {
      withCopy((copy) => {
        const root = dirname(copy.dir);
        expect(listRecordings(root)[0]!.problems).toEqual([]);
        writeFileSync(join(copy.dir, "check.json"), "{ not json");
        expect(listRecordings(root)[0]!.problems).toEqual([expect.stringMatching(/check\.json .*cannot be read/)]);
        rmSync(join(copy.dir, "check.json"));
        expect(listRecordings(root)[0]!.problems).toEqual([]);
      });
    });

    it("shows what this package just wrote", () => {
      withCopy((copy) => {
        const root = dirname(copy.dir);
        expect(listRecordings(root)[0]!.replay).toBeUndefined();
        const replay = { records: 2, pages: 1, durationMs: 1200, goldenOk: true, at: "2026-12-08T10:00:00.000Z" };
        copy.saveReplay(replay);
        expect(listRecordings(root)[0]!.replay).toEqual(replay);
        copy.saveReplay({ ...replay, records: 3 });
        expect(listRecordings(root)[0]!.replay).toEqual({ ...replay, records: 3 });
      });
    });

    it("picks up folders copied in or deleted by hand", () => {
      withCopy((mine) => {
        const root = dirname(mine.dir);
        expect(listRecordings(root).map((e) => e.id)).toEqual([folder.id]);
        const added = copy(folder, root, "copied-in-by-hand");
        expect(listRecordings(root).map((e) => e.id).sort()).toEqual(["copied-in-by-hand", folder.id].sort());
        rmSync(mine.dir, { recursive: true, force: true });
        expect(listRecordings(root).map((e) => e.id)).toEqual(["copied-in-by-hand"]);
        rmSync(added, { recursive: true, force: true });
        expect(listRecordings(root)).toEqual([]);
      });
    });
  });

  it("finds a folder by name, and nothing for names that are not Recording folders", () => {
    expect(findRecording(root, folder.id)?.dir).toBe(folder.dir);
    expect(findRecording(root, "../outside")).toBeUndefined();
    expect(findRecording(root, "no-such-recording")).toBeUndefined();
  });
});

/** Runs `test` on a copy of the Recording folder, alone in its own root. */
function withCopy(test: (copy: RecordingFolder) => void): void {
  const other = mkdtempSync(join(tmpdir(), "wc-recordings-copy-"));
  try {
    test(openRecordingFolder(copy(folder, other, folder.id)));
  } finally {
    rmSync(other, { recursive: true, force: true });
  }
}

/** The Recording and Workflow files exactly as they are on disk. */
function files(folder: RecordingFolder): Record<string, string | undefined> {
  const at = (name: string) => (existsSync(join(folder.dir, name)) ? readFileSync(join(folder.dir, name), "utf8") : undefined);
  return { recording: at("bundle.json"), workflow: at("flow.draft.json") };
}

/** Copies a Recording folder into `root` under another name; returns the copy's path. */
function copy(from: RecordingFolder, root: string, name: string): string {
  const to = join(root, name);
  cpSync(from.dir, to, { recursive: true });
  return to;
}
