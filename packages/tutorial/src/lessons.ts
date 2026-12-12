/**
 * The three tutorial lessons and their answer keys, built from the fixture site's data so every check is exact.
 *   1. Cards: walk markets → tile → filings, then a card list with a "Next ›" control (scripted, no page loads)
 *   2. Table: the registry-style filing history (rows vs cells, PDF link vs cell, page numbers vs "Next")
 *   3. One page: notice cards with no pagination (there is no next page to mark)
 */
import type { Fingerprint } from "@webcrawler/dsl";
import {
  FILINGS,
  NOTICES,
  PAGE_SIZE,
  REGISTRY_COMPANY,
  REGISTRY_FILINGS,
  REGISTRY_PAGE_SIZE,
  registryDocumentPath,
} from "@webcrawler/fixture-site";

/** field → test for a raw value the recorder captured, for one entry of the list. */
export type RowKey = Record<string, (raw: string) => boolean>;

export interface FieldStep {
  field: string;
  /** CSS selector of the element to click in entry 1 (the coach points at it). */
  target: string;
  /** What to call it in messages ("the date"). */
  label: string;
  text: string;
  /** Extra hint when the field is right but the value is not, e.g. a whole line instead of the date. */
  hint?: string;
  /** Shown after it is saved. */
  praise?: string;
}

export interface Lesson {
  id: string;
  title: string;
  intro: string;
  /** Path the lesson starts at. */
  startPath: string;
  /** Path of the list page. Marks are only accepted there. */
  listPath: string;
  /** Present when the lesson starts with clicking through to the list. */
  walk?: { text: string; done: string; target: string };
  listText: string;
  /** The two elements to click when marking the list (entry 1, entry 2). */
  listTargets: [string, string];
  /** Accepted entry counts for the list mark (entries on one page). */
  counts: number[];
  rows: RowKey[];
  fields: FieldStep[];
  /** How to recognise the right next-page control, or null when the list has only one page. */
  next: { text: string; matches: (fp: Fingerprint) => boolean; target: string } | null;
  noNextText?: string;
  expected: { items: number; pages: number };
  noun: string;
  recap: string[];
}

const norm = (s: string) => s.replace(/\s+/g, " ").trim();
const oneOf =
  (...values: string[]) =>
  (raw: string) =>
    values.includes(norm(raw));
const containsAll =
  (...parts: string[]) =>
  (raw: string) =>
    parts.every((p) => norm(raw).includes(p)) && norm(raw).length <= parts.join(" ").length + 60;

export const FIELD_NAMES: Record<string, string> = {
  title: "title",
  filing_date: "date",
  document_url: "document link",
  company_name: "company name",
};

export function lessons(): Lesson[] {
  return [cardsLesson(), tableLesson(), noticesLesson()];
}

const CARDS_RECAP = [
  "Clicks before marking are the route the crawler repeats.",
  "Two marked entries teach the crawler what one entry is; the dashed boxes show every entry it found.",
  "A field mark is a rule: the same spot in every entry.",
  "The same link can give two fields: text for the title, href for the document.",
];

function cardsFields(): FieldStep[] {
  return [
    {
      field: "title",
      target: "li.filing:nth-child(1) a.title",
      label: "title",
      text: "Now the fields. Click the title of filing 1 (the blue link). In the Field box choose “title”, set “Value from” to “text”, and press Save field.",
      praise: "One mark = one rule for every entry.",
    },
    {
      field: "document_url",
      target: "li.filing:nth-child(1) a.title",
      label: "document link",
      text: "The same link also holds the document's address. Click the title link again, choose “document_url”, keep “Value from: href”, and Save.",
      praise: "Same element, different value: its text is the title, its href is the document.",
    },
    {
      field: "filing_date",
      target: "li.filing:nth-child(1) time",
      label: "date",
      text: "Click the date of filing 1 and save it as “filing_date”. “Value from: datetime” gives a clean date; “text” works too.",
    },
    { field: "company_name", target: "li.filing:nth-child(1) .company", label: "company name", text: "Last field: click the company name in filing 1 and save it as “company_name” (Value from: text)." },
  ];
}

function cardsLesson(): Lesson {
  return {
    id: "cards",
    title: "A list of cards",
    intro:
      "A recording teaches the crawler two things: the route to the list, and what to take from each entry. " +
      "You show it one example; it repeats that for every entry on every page.",
    startPath: "/markets",
    listPath: "/filings",
    walk: {
      text: "Step 1 is the route. Click the “Company filings” tile (it appears after a moment). Each click you make now becomes a step the crawler repeats on every Replay.",
      done: "You reached the list. That tile click is now step 1 of the route.",
      target: `[data-testid="filings-tile"]`,
    },
    listTargets: ["li.filing:nth-child(1) time", "li.filing:nth-child(2) time"],
    listText:
      "Show the crawler what one entry is. Press “Mark list items” in the toolbar, then click the date of the first filing and the date of the second filing.",
    counts: [PAGE_SIZE, FILINGS.length % PAGE_SIZE || PAGE_SIZE],
    rows: FILINGS.map((f) => ({
      title: oneOf(f.name),
      filing_date: oneOf(f.displayDate, f.date),
      document_url: oneOf(f.file),
      company_name: oneOf(f.issuer),
    })),
    fields: cardsFields(),
    next: {
      text: "Press “Mark next page”, then click “Next ›” below the list.",
      matches: (fp) => fp.tag === "a" && /(^|\s)next(\s|$)/.test(fp.attributes?.class ?? ""),
      target: "a.next",
    },
    expected: { items: FILINGS.length, pages: Math.ceil(FILINGS.length / PAGE_SIZE) },
    noun: "filings",
    recap: CARDS_RECAP,
  };
}

const TABLE_RECAP = [
  "Mark the same cell in two different rows: the header row is skipped automatically.",
  "document_url is the link's address: click the link itself.",
  "Mark “Next”, never a page number.",
  "Clicking around (like the Filter panel) adds nothing useful: only click what leads to the list.",
];

function tableFields(): FieldStep[] {
  return [
    { field: "filing_date", target: "#fhTable tr:nth-child(2) > td:nth-child(1)", label: "date", text: "Click the date in row 1 and save it as “filing_date” (Value from: text)." },
    {
      field: "title",
      target: "#fhTable tr:nth-child(2) > td:nth-child(3)",
      label: "description",
      text: "Click the description cell of row 1 (click beside the bold words, so the whole cell is picked) and save it as “title”.",
      hint: "Pick the whole description cell, not just the bold part: click to the right of the text, or use “Parent ↑”.",
    },
    {
      field: "document_url",
      target: "#fhTable tr:nth-child(2) a.download",
      label: "PDF link",
      text: "Click “View PDF” in row 1 and save it as “document_url”. The value is the link's address (href), not the words “View PDF”.",
    },
  ];
}

function tableLesson(): Lesson {
  return {
    id: "table",
    title: "A table, like Companies House",
    intro:
      "This page looks like a registry's filing history: a table with a header row, a PDF link inside each row, and page numbers. " +
      "These are the spots where the first Companies House recording went wrong.",
    startPath: `/registry/company/${REGISTRY_COMPANY}/filing-history`,
    listPath: `/registry/company/${REGISTRY_COMPANY}/filing-history`,
    listText:
      "Here the route is just this page, so start marking. Press “Mark list items”, then click the date in the first row and the date in the second row. Two cells of the same row are not two entries.",
    listTargets: ["#fhTable tr:nth-child(2) > td:nth-child(1)", "#fhTable tr:nth-child(3) > td:nth-child(1)"],
    counts: [REGISTRY_PAGE_SIZE, REGISTRY_FILINGS.length % REGISTRY_PAGE_SIZE || REGISTRY_PAGE_SIZE],
    rows: REGISTRY_FILINGS.map((f) => ({
      filing_date: oneOf(f.displayDate),
      title: containsAll(f.headline, f.detail),
      document_url: oneOf(registryDocumentPath(f)),
    })),
    fields: tableFields(),
    next: {
      text: "Press “Mark next page” and click “Next” after the page numbers. A page number like “2” only works once; “Next” works from every page.",
      matches: (fp) => fp.attributes?.id === "next-page",
      target: "#next-page",
    },
    expected: { items: REGISTRY_FILINGS.length, pages: Math.ceil(REGISTRY_FILINGS.length / REGISTRY_PAGE_SIZE) },
    noun: "filings",
    recap: TABLE_RECAP,
  };
}

const NOTICES_RECAP = [
  "When a list has no Next control, mark nothing: the crawler reads the single page.",
  "The title and the document link can be different elements; each is its own field.",
  "Click exactly the value you want, not the line around it.",
];

function noticesFields(): FieldStep[] {
  return [
    { field: "title", target: "article.notice:nth-of-type(1) h3", label: "title", text: "Click the title of notice 1 and save it as “title”." },
    {
      field: "filing_date",
      target: "article.notice:nth-of-type(1) time",
      label: "date",
      text: "Click the date of notice 1 and save it as “filing_date”.",
      hint: "Click the date itself, not the whole “Published …” line: the word “Published” would end up in the value.",
    },
    { field: "document_url", target: "article.notice:nth-of-type(1) a.download", label: "document link", text: "Click “Download (PDF)” in notice 1 and save it as “document_url”." },
  ];
}

function noticesLesson(): Lesson {
  return {
    id: "one-page",
    title: "One page, no Next",
    intro: "Not every list has more pages. This one fits on a single page, and the download link says “Download (PDF)” instead of the title.",
    startPath: "/notices",
    listPath: "/notices",
    listText: "Press “Mark list items” and click the title of the first notice, then the title of the second notice.",
    listTargets: ["article.notice:nth-of-type(1) h3", "article.notice:nth-of-type(2) h3"],
    counts: [NOTICES.length],
    rows: NOTICES.map((n) => ({
      title: oneOf(n.title),
      filing_date: oneOf(n.displayDate, n.date),
      document_url: oneOf(n.file),
    })),
    fields: noticesFields(),
    next: null,
    noNextText: "Look below the list: there is no “Next” or page numbers. Press “There is no next page” in this panel.",
    expected: { items: NOTICES.length, pages: 1 },
    noun: "notices",
    recap: NOTICES_RECAP,
  };
}
