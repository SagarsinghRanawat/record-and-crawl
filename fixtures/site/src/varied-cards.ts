/**
 * Cards of one List that are not built alike, on two pages: one starts with a badge, one wraps its title, one lacks the
 * element the others have around everything, and one has a link in its title and no date. A "Related" list below them
 * holds cards of the same kind that do not belong to the List. The second page has a notice above the List, so what is
 * around it differs too.
 * With `?names=no` the elements have no classes, and nothing but the tags tells them apart.
 */
export interface VariedCard {
  title: string;
  /** Missing on the card that has none. */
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
] as const satisfies readonly VariedCard[];

const RELATED: readonly VariedCard[] = [
  { title: "Related report", date: "01-Jan-2020", file: "/docs/related-1.pdf" },
  { title: "Another related report", date: "02-Jan-2020", file: "/docs/related-2.pdf" },
];

const framed = (html: string) => `<div class="frame">${html}</div>`;
const title = (html: string) => `<div class="title">${html}</div>`;
const rest = ({ date, file }: VariedCard) => `${date ? `<div class="date">${date}</div>` : ""}<a class="file" href="${file}">PDF</a>`;
const plain = (card: VariedCard) => framed(title(card.title) + rest(card));

function cards(): string {
  const [first, second, badge, bold, bare, linked] = VARIED_CARDS;
  const html = [
    plain(first),
    plain(second),
    framed(`<div class="badge">New</div>${title(badge.title)}${rest(badge)}`),
    framed(title(`<b><span>${bold.title}</span></b>`) + rest(bold)),
    title(bare.title) + rest(bare),
    framed(title(`<a href="/docs/other.pdf">${linked.title}</a>`) + rest(linked)),
  ];
  return html.map((card) => `<li>${card}</li>`).join("\n");
}

export function variedCardsPage(page: number, hasNames: boolean): string {
  const link = `/varied-cards?${hasNames ? "" : "names=no&"}page=2`;
  const html = `<h1>Reports</h1>
${page === 2 ? "<p>You are on the second page.</p>" : ""}
<ul>${cards()}</ul>
<aside><h2>Related</h2><ul>${RELATED.map((card) => `<li>${plain(card)}</li>`).join("")}</ul></aside>`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Reports</title></head>
<body>${hasNames ? html : html.replace(/ class="\w+"/g, "")}
${page === 2 ? "" : `<nav><a href="${link}">Next</a></nav>`}
</body></html>`;
}
