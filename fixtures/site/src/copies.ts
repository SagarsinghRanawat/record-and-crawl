/**
 * A list of notices, with another one above it that holds the same titles and links. `above` says which:
 *   popular    a "most read" list, whose entries hold the title only
 *   newest     its first entry once more, on its own
 *   same       the same entries once more, so nothing tells the two lists apart
 *   the others the same entries, where nobody can see them
 * With `late` the list itself arrives a moment after the page, as from a script that loads it.
 */
export const COPIED_NOTICES = [
  { title: "Notice of a dividend", date: "18-Dec-2026" },
  { title: "Change of auditor", date: "11-Dec-2026" },
  { title: "Closure of the register", date: "04-Dec-2026" },
] as const;

const HIDING = {
  "not-displayed": "display: none",
  invisible: "visibility: hidden",
  transparent: "opacity: 0",
  folded: "height: 0; overflow: hidden",
  "off-page": "position: absolute; left: -9999px",
} as const;
export const HIDDEN_COPIES = Object.keys(HIDING) as (keyof typeof HIDING)[];

const link = (title: string, i: number) => `<a href="/docs/notices/N-000${i + 1}.pdf">${title}</a>`;
const notices = COPIED_NOTICES.map(({ title, date }, i) => `<li><h3>${link(title, i)}</h3><p>${date}</p></li>`);
const entries = notices.join("");
const popular = COPIED_NOTICES.map(({ title }, i) => `<li>${link(title, i)}</li>`).join("");

function listAbove(above: string | null): string {
  if (above === null) return "";
  if (above === "popular") return `<ul id="above">${popular}</ul>`;
  if (above === "newest") return `<ul id="above">${notices[0]}</ul>`;
  const style = Object.entries(HIDING).find(([name]) => name === above)?.[1] ?? "";
  return `<div style="${style}"><ul id="above">${entries}</ul></div>`;
}

export function copiesPage(above: string | null, isLate: boolean): string {
  const list = `<ul id="all">${entries}</ul>`;
  const later = `<script>setTimeout(() => { document.getElementById("place").innerHTML = ${JSON.stringify(list)}; }, 1500);</script>`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Notices</title></head>
<body><h1>Notices</h1>
${listAbove(above)}
<div id="place">${isLate ? "" : list}</div>${isLate ? later : ""}
</body></html>`;
}
