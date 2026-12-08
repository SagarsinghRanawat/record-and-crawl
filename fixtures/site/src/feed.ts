/**
 * A fourth fixture pattern, shaped like sec.gov's "latest filings" list: a list of rows, and below it a form of
 * `<input type="button">` controls that navigate with onclick. Page 1 has only "Next 5"; the middle pages have
 * "Previous 5" FIRST and then "Next 5"; the last page has only "Previous 5". So the same position holds a different
 * control from page to page, and only the button's own text tells them apart.
 */
export const FEED_PAGE_SIZE = 5;
export const FEED_TOTAL = 12;

export interface FeedRow {
  id: string;
  title: string;
}

export const FEED_ROWS: FeedRow[] = Array.from({ length: FEED_TOTAL }, (_, i) => ({
  id: `FD-${String(i + 1).padStart(3, "0")}`,
  title: `Feed filing ${i + 1}`,
}));

export function feedPage(start: number): string {
  const s = Math.min(Math.max(0, Math.floor(start) || 0), FEED_TOTAL - 1);
  const rows = FEED_ROWS.slice(s, s + FEED_PAGE_SIZE);
  const prev = s > 0 ? `<input type="button" value="Previous ${FEED_PAGE_SIZE}" onclick="location.href='?start=${Math.max(0, s - FEED_PAGE_SIZE)}'">` : "";
  const next = s + FEED_PAGE_SIZE < FEED_TOTAL ? `<input type="button" value="Next ${FEED_PAGE_SIZE}" onclick="location.href='?start=${s + FEED_PAGE_SIZE}'">` : "";
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Filings feed</title>
<style>body { font-family: system-ui, sans-serif; margin: 2rem; max-width: 40rem; } ul { padding: 0; list-style: none; } li { padding: .3rem 0; border-bottom: 1px solid #eee; } form { margin-top: 1rem; }</style></head>
<body><h1>Latest filings</h1>
<ul id="feed">${rows.map((r) => `<li class="feed-row"><span class="feed-title">${r.title}</span> <span class="feed-id">${r.id}</span></li>`).join("")}</ul>
<form onsubmit="return false">${prev}${next}</form>
</body></html>`;
}
