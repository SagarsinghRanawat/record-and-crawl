/**
 * A third fixture pattern: a short list of notices on ONE page, with no pagination at all. Each notice is a card whose
 * download link says "Download (PDF)" rather than the notice title, so the title and the document link are different
 * elements. Used by the recorder tutorial (lesson 3: "there is no next page").
 */
export interface Notice {
  id: string;
  title: string;
  date: string;
  displayDate: string;
  file: string;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const TITLES = [
  "Notice of annual general meeting",
  "Change of registered office",
  "Dividend declaration",
  "Results of general meeting",
  "Director dealing notification",
  "Notice of share buyback",
];

export const NOTICES: Notice[] = TITLES.map((title, i) => {
  const d = new Date(Date.UTC(2026, 10, 20) - i * 9 * 86_400_000);
  const id = `N-${String(600 - i * 17).padStart(4, "0")}`;
  return {
    id,
    title,
    date: d.toISOString().slice(0, 10),
    displayDate: `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`,
    file: `/docs/notices/${id}.pdf`,
  };
});

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function noticesPage(): string {
  const cards = NOTICES.map(
    (n) => `<article class="notice">
      <h3 class="notice-title">${esc(n.title)}</h3>
      <p class="meta">Published <time datetime="${n.date}">${n.displayDate}</time></p>
      <a class="download" href="${n.file}">Download (PDF)</a>
    </article>`,
  ).join("\n");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Notices - Example Holdings PLC</title>
<style>
  body { font-family: system-ui, sans-serif; margin: 2rem; max-width: 50rem; }
  .notices { display: grid; grid-template-columns: repeat(2, 1fr); gap: 1rem; }
  .notice { border: 1px solid #ddd; border-radius: 8px; padding: .8rem 1rem; }
  .notice-title { margin: 0 0 .3rem; font-size: 1.05rem; }
  .meta { margin: 0 0 .5rem; color: #555; }
</style></head>
<body>
  <h1>Notices</h1>
  <p>All notices published by Example Holdings PLC this year.</p>
  <section class="notices" aria-label="Notices">
    ${cards}
  </section>
  <footer><p>${NOTICES.length} notices</p></footer>
</body></html>`;
}
