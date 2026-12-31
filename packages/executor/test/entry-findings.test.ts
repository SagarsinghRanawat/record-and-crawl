/** The part of the comparison with the marked values that looks at every entry a Replay read, not only the marked ones. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { validateWorkflow, type Workflow } from "@webcrawler/dsl";
import { startFixtureSite, VARIED_CARDS, type FixtureSite } from "@webcrawler/fixture-site";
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

function cardsWorkflow(selectors: Selectors, query: string): Workflow {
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
          { id: "open", type: "navigate", url: `${site.url}/varied-cards${query}` },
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
  query?: string;
  options?: ReplayOptions;
  golden?: ItemValues[];
}

async function findings({ query = "", options, golden = VARIED_CARDS.slice(0, 2), ...selectors }: Check = {}): Promise<EntryFinding[] | undefined> {
  const workflow = cardsWorkflow(selectors, query);
  const { items, paths } = await replayWorkflow(workflow, { headless: true, readPaths: true, ...options });
  const report = compareWithGolden(workflow, { items, paths, golden });
  expect(report).toMatchObject({ ok: true });
  return report.findings;
}

describe("the entries of a Replay, beside the marked ones", { timeout: 120_000 }, () => {
  it("are read from the same part when wrapped differently, or shifted by an element the marked ones do not have", async () => {
    // The one card without a date, on each of the two pages.
    expect(await findings()).toEqual([{ kind: "empty-field", field: "date", count: 2, of: 12 }]);
  });

  it("are counted when a Field is read from another part", async () => {
    // The badge instead of the title.
    expect(await findings({ title: "div:not(:has(div))" })).toContainEqual({ kind: "other-part", field: "title", count: 2, of: 12 });
    // The link in the title instead of the document.
    expect(await findings({ file: "a" })).toContainEqual({ kind: "other-part", field: "file", count: 2, of: 12 });
  });

  it("are counted when a Field is read from outside the entry, the marked ones included", async () => {
    const golden = VARIED_CARDS.slice(0, 2).map((card) => ({ ...card, title: "Reports" }));
    expect(await findings({ title: "xpath/preceding::h1", golden })).toContainEqual({ kind: "other-part", field: "title", count: 12, of: 12 });
  });

  it("are counted when they lie outside the part of the page with the marked ones, on every page", async () => {
    expect(await findings({ list: "li" })).toContainEqual({ kind: "outside-list", count: 4, of: 16 });
  });

  it("count up to the Item limit only", async () => {
    expect(await findings({ list: "li", options: { maxItems: 7 } })).toEqual([
      { kind: "empty-field", field: "date", count: 1, of: 7 },
      { kind: "outside-list", count: 1, of: 7 },
    ]);
  });

  it("are asked about when only the number of equal elements differs, because that does not tell which is which", async () => {
    // The card with a badge, where it is wrong, and the one without a date, where it is right.
    const unnamed = { query: "?names=no", title: "div:not(:has(div))", date: "div:not(:has(div)) + div", file: "a" };
    expect(await findings(unnamed)).toContainEqual({ kind: "other-part", field: "title", count: 4, of: 12 });
  });

  it("are not looked at in a normal Replay", async () => {
    expect(await findings({ options: { readPaths: false } })).toBeUndefined();
  });
});
