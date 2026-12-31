/**
 * Cards of one List that are not built alike, on two pages: one starts with a badge, one wraps its title and has a note
 * beside its date, one lacks the element the others have around everything, one lacks that and its date and has a link in
 * its title, and one has a badge but no date. A "Related" list below them holds cards of the same kind that do not belong
 * to the List. The second page has a notice above the List, so what is around it differs too.
 * With `?names=no` the elements have no classes, and nothing but the tags tells them apart.
 */
export interface VariedCard {
  title: string;
  /** Missing on the cards that have none. */
  date?: string;
  file: string;
}

export const VARIED_CARDS = [
  { title: "Annual report", date: "18-Dec-2026", file: "/docs/annual.pdf" },
  { title: "Half-year report", date: "17-Dec-2026", file: "/docs/half-year.pdf" },
  { title: "Report with a badge", date: "16-Dec-2026", file: "/docs/badge.pdf" },
  { title: "Report in bold", date: "15-Dec-2026", file: "/docs/bold.pdf" },
  { title: "Report without a frame", date: "14-Dec-2026", file: "/docs/frame.pdf" },
  { title: "Report about another", file: "/docs/linked.pdf" },
  { title: "Report with a badge and no date", file: "/docs/badge-only.pdf" },
] as const satisfies readonly VariedCard[];

const RELATED: readonly VariedCard[] = [
  { title: "Related report", date: "01-Jan-2020", file: "/docs/related-1.pdf" },
  { title: "Another related report", date: "02-Jan-2020", file: "/docs/related-2.pdf" },
];

const framed = (html: string) => `<div class="frame">${html}</div>`;
const title = (html: string) => `<div class="title">${html}</div>`;
const day = (date: string, note = "") => `<div class="date"><time>${date}</time>${note}</div>`;
const link = (file: string) => `<a class="file" href="${file}">PDF</a>`;
const rest = ({ date, file }: VariedCard) => (date ? day(date) : "") + link(file);
const plain = (card: VariedCard) => framed(title(card.title) + rest(card));

function cards(): string {
  const [first, second, badge, bold, bare, linked, badgeOnly] = VARIED_CARDS;
  const html = [
    plain(first),
    plain(second),
    framed(`<div class="badge">New</div>${title(badge.title)}${rest(badge)}`),
    framed(title(`<b><span>${bold.title}</span></b>`) + day(bold.date, " <small>corrected</small>") + link(bold.file)),
    title(bare.title) + rest(bare),
    title(`<a href="/docs/other.pdf">${linked.title}</a>`) + rest(linked),
    framed(`<div class="badge">New</div>${title(badgeOnly.title)}${rest(badgeOnly)}`),
  ];
  return html.map((card) => `<li>${card}</li>`).join("\n");
}

export function variedCardsPage(page: number, hasNames: boolean): string {
  const next = `/varied-cards?${hasNames ? "" : "names=no&"}page=2`;
  const html = `<h1>Reports</h1>
${page === 2 ? "<p>You are on the second page.</p>" : ""}
<ul>${cards()}</ul>
<aside><h2>Related</h2><ul>${RELATED.map((card) => `<li>${plain(card)}</li>`).join("")}</ul></aside>`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Reports</title></head>
<body>${hasNames ? html : html.replace(/ class="\w+"/g, "")}
${page === 2 ? "" : `<nav><a href="${next}">Next</a></nav>`}
</body></html>`;
}
