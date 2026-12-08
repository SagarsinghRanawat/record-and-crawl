/**
 * A second fixture pattern, modelled on a government company registry's "filing history" page (checked against a saved
 * snapshot of UK Companies House, 2026-12-08):
 *   - server-rendered <table>; the header row (<th>) sits inside the same <tbody> as the data rows; rows have no classes
 *   - a "Type" column hidden by CSS until a "Show filing type" toggle is used
 *   - the PDF link is nested (td > div > a) and carries visually-hidden description text
 *   - pagination bar with numbered page links *and* a "Next page" link; each page is a full page load (?page=N);
 *     no Next link on the last page
 *   - a "Filter by category" panel above the table that users tend to click on
 */
export interface RegistryFiling {
  docId: string;
  date: string;
  displayDate: string;
  type: string;
  headline: string;
  detail: string;
  pages: number;
}

export const REGISTRY_COMPANY = "00000001";
export const REGISTRY_PAGE_SIZE = 25;

const TYPES = [
  ["SH06", "Cancellation of shares.", "Statement of capital"],
  ["CS01", "Confirmation statement", "made with no updates"],
  ["AA", "Group of companies' accounts", "made up to 28 February"],
  ["TM01", "Termination of appointment", "of a director"],
] as const;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export const REGISTRY_FILINGS: RegistryFiling[] = Array.from({ length: 60 }, (_, i) => {
  const d = new Date(Date.UTC(2026, 10, 24) - i * 5 * 86_400_000);
  const [type, headline, detail] = TYPES[i % TYPES.length]!;
  return {
    // Opaque, non-sequential-looking ids, like the real service.
    docId: Buffer.from(`doc-${(i * 7919 + 104_729).toString(36)}-adiqzkcx`).toString("base64url"),
    date: d.toISOString().slice(0, 10),
    displayDate: `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`,
    type,
    headline,
    detail: `${detail} ${d.getUTCFullYear()}`,
    pages: 1 + (i % 5),
  };
});

export const REGISTRY_TOTAL_PAGES = Math.ceil(REGISTRY_FILINGS.length / REGISTRY_PAGE_SIZE);

export const registryDocumentPath = (f: RegistryFiling) =>
  `/registry/company/${REGISTRY_COMPANY}/filing-history/${f.docId}/document?format=pdf&download=0`;

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function registryPage(page: number): string {
  const rows = REGISTRY_FILINGS.slice((page - 1) * REGISTRY_PAGE_SIZE, page * REGISTRY_PAGE_SIZE)
    .map(
      (f) => `<tr>
        <td class="nowrap"> ${f.displayDate} </td>
        <td class="filing-type sft-toggled js-hidden"> ${f.type} </td>
        <td> <strong>${esc(f.headline)}</strong> ${esc(f.detail)} </td>
        <td class="nowrap"><div class="govuk-!-padding-bottom-2"><a href="${esc(registryDocumentPath(f))}" target="_blank" class="download govuk-link">View PDF <span class="govuk-visually-hidden"> <strong>${esc(f.headline)}</strong> ${esc(f.detail)} - link opens in a new window - ${f.pages} pages</span></a> (${f.pages} pages)</div></td>
      </tr>`,
    )
    .join("\n");
  const numbers = Array.from({ length: REGISTRY_TOTAL_PAGES }, (_, i) => i + 1)
    .map(
      (n) =>
        `<li class="govuk-pagination__item${n === page ? " govuk-pagination__item--current" : ""}"><a id="pageNo${n}" class="govuk-link govuk-pagination__link" href="?page=${n}">${n}</a></li>`,
    )
    .join("");
  const next =
    page < REGISTRY_TOTAL_PAGES
      ? `<div class="govuk-pagination__next"><a class="govuk-link govuk-pagination__link" id="next-page" href="?page=${page + 1}" rel="next"><span class="govuk-pagination__link-title">Next<span class="govuk-visually-hidden"> page</span></span></a></div>`
      : "";
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Filing history - Example Holdings PLC - Registry</title>
<style>
  body { font-family: system-ui, sans-serif; margin: 2rem; max-width: 70rem; }
  .js-hidden { display: none; }
  .show-types .js-hidden { display: table-cell; }
  .govuk-visually-hidden { position: absolute !important; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
  table { border-collapse: collapse; width: 100%; } td, th { text-align: left; padding: .4rem; border-bottom: 1px solid #ddd; vertical-align: top; }
  .govuk-pagination__list { list-style: none; display: inline-flex; gap: .6rem; padding: 0; }
</style></head>
<body>
  <h1>EXAMPLE HOLDINGS PLC</h1>
  <p>Company number ${REGISTRY_COMPANY}</p>
  <div class="govuk-tabs__panel" id="filter-panel">
    <h2>Filter by category</h2>
    <p>Accounts · Capital · Confirmation statements · Officers</p>
    <label><input type="checkbox" id="show-filing-type"> Show filing type</label>
  </div>
  <div id="filing-history-content">
    <table id="fhTable" class="full-width-table"><tbody>
      <tr><th>Date</th><th class="filing-type sft-toggled js-hidden">Type</th><th>Description</th><th>View / Download</th></tr>
      ${rows}
    </tbody></table>
  </div>
  <nav class="govuk-pagination" aria-label="Pagination"><ul class="govuk-pagination__list">${numbers}</ul>${next}</nav>
  <script>
    document.getElementById("show-filing-type").addEventListener("change", function (e) {
      document.getElementById("fhTable").classList.toggle("show-types", e.target.checked);
    });
  </script>
</body></html>`;
}
