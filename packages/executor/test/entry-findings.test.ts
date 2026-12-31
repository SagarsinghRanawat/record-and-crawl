/** The part of the comparison with the marked values that looks at every entry a Replay read, not only the marked ones. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { validateWorkflow, type Workflow } from "@webcrawler/dsl";
import { COPIED_NOTICES, startFixtureSite, VARIED_CARDS, type FixtureSite } from "@webcrawler/fixture-site";
import { compareWithGolden, replayWorkflow, type EntryFinding, type ItemValues, type ReplayOptions } from "../src/index.js";

let site: FixtureSite;
beforeAll(async () => {
  site = await startFixtureSite();
});
afterAll(() => site.close());

interface Selectors {
  list?: string;
  title?: string;
  date?: string;
  file?: string;
}
const NAMED = { list: "body > ul > li", title: ".title", date: ".date", file: "a.file" };

function cardsWorkflow(selectors: Selectors, path: string): Workflow {
  const { list, title, date, file } = { ...NAMED, ...selectors };
  const fields = [
    { field: "title", selectors: [title], transforms: ["trim"] },
    { field: "date", selectors: [date], transforms: ["trim"] },
    { field: "file", selectors: [file], attribute: "href" },
  ];
  const checked = validateWorkflow({
    flowFormat: "webcrawler.flow/v1",
    flowId: "cards",
    version: 1,
    title: "Cards",
    source: { country: "ZZ", name: "Cards", url: site.url },
    target: { schema: "custom", fields: fields.map(({ field }) => ({ name: field, type: "string" })) },
    timeout: 3000,
    strategies: [
      {
        id: "ui",
        kind: "ui",
        steps: [
          { id: "open", type: "navigate", url: `${site.url}${path}` },
          {
            id: "pages",
            type: "paginate",
            strategy: "nextButton",
            selectors: ["nav a"],
            steps: [{ id: "each", type: "forEach", itemSelectors: [list], as: "item", steps: [{ id: "read", type: "extract", scope: "item", fields }] }],
          },
        ],
      },
    ],
  });
  if (!checked.ok) throw new Error(JSON.stringify(checked.issues));
  return checked.workflow;
}

interface Check extends Selectors {
  path?: string;
  options?: ReplayOptions;
  golden?: ItemValues[];
}

async function findings({ path = "/varied-cards", options, golden = VARIED_CARDS.slice(0, 2), ...selectors }: Check = {}): Promise<EntryFinding[] | undefined> {
  const workflow = cardsWorkflow(selectors, path);
  const { items, paths } = await replayWorkflow(workflow, { headless: true, readPaths: true, ...options });
  const report = compareWithGolden(workflow, { items, paths, golden });
  expect(report).toMatchObject({ ok: true });
  return report.findings;
}

describe("the entries of a Replay, beside the marked ones", { timeout: 120_000 }, () => {
  it("are read from the same part when wrapped differently, or shifted by an element the marked ones do not have", async () => {
    // The two cards without a date, on each of the two pages.
    expect(await findings()).toEqual([{ kind: "empty-field", field: "date", count: 4, of: 14 }]);
  });

  it("are counted when a Field is read from another part", async () => {
    // The badge instead of the title.
    expect(await findings({ title: "div:not(:has(div))" })).toContainEqual({ kind: "other-part", field: "title", count: 4, of: 14 });
    // The link in the title instead of the document.
    expect(await findings({ file: "a" })).toContainEqual({ kind: "other-part", field: "file", count: 2, of: 14 });
  });

  it("are counted when a Field is read from outside the entry, the marked ones included", async () => {
    const golden = VARIED_CARDS.slice(0, 2).map((card) => ({ ...card, title: "Reports" }));
    expect(await findings({ title: "xpath/preceding::h1", golden })).toContainEqual({ kind: "other-part", field: "title", count: 14, of: 14 });
  });

  it("are counted when they lie outside the part of the page with the marked ones, on every page", async () => {
    expect(await findings({ list: "li" })).toContainEqual({ kind: "outside-list", count: 4, of: 18 });
  });

  it("are held against the marked entries, not against a copy of one of them elsewhere on the page", async () => {
    const copies = { path: "/notice-copies?above=newest", list: "li", title: "h3", date: "p", file: "a" };
    const golden = COPIED_NOTICES.slice(0, 2).map((notice, i) => ({ ...notice, file: `/docs/notices/N-000${i + 1}.pdf` }));
    expect(await findings({ ...copies, golden })).toEqual([{ kind: "outside-list", count: 1, of: 4 }]);
  });

  it("count up to the Item limit only", async () => {
    expect(await findings({ list: "li", options: { maxItems: 8 } })).toEqual([
      { kind: "empty-field", field: "date", count: 2, of: 8 },
      { kind: "outside-list", count: 1, of: 8 },
    ]);
  });

  it("are asked about when only the number of equal elements differs, because that does not tell which is which", async () => {
    // The card with a badge and a date, where it is wrong, and the one with neither, where it is right.
    const unnamed = { path: "/varied-cards?names=no", title: "div:not(:has(div))", date: "time", file: "a" };
    expect(await findings(unnamed)).toEqual([
      { kind: "other-part", field: "title", count: 4, of: 14 },
      { kind: "empty-field", field: "date", count: 4, of: 14 },
      // The badge shifts the date. A note beside a date does not: it is still the first in its part.
      { kind: "other-part", field: "date", count: 2, of: 14 },
      // The link in the title, although that title looks like the element around the other cards.
      { kind: "other-part", field: "file", count: 2, of: 14 },
    ]);
  });

  it("are not held against a marked entry whose value is not known, although it is read there like in others", async () => {
    const [annual, , , , , linked] = VARIED_CARDS;
    // The recorder could not tell which link of the second one is the document.
    const golden = [annual, { title: linked.title }];
    const noDate = { kind: "empty-field", field: "date", count: 4, of: 14 };
    expect(await findings({ golden, file: "a" })).toEqual([noDate, { kind: "other-part", field: "file", count: 2, of: 14 }]);
    expect(await findings({ golden })).toEqual([noDate]);
  });

  it("are all asked about when no marked entry has a known value for the Field", async () => {
    const golden = VARIED_CARDS.slice(0, 2).map(({ title }) => ({ title }));
    expect(await findings({ golden })).toContainEqual({ kind: "other-part", field: "file", count: 14, of: 14 });
  });

  it("are not looked at in a normal Replay", async () => {
    expect(await findings({ options: { readPaths: false } })).toBeUndefined();
  });
});
