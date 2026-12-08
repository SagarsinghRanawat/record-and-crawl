/**
 * A fifth fixture pattern, shaped like sec.gov's "latest filings" table: every filing takes TWO `<tr>` rows. A company
 * row (one cell holding the company link) comes first, then the filing row (six cells: form, documents, description,
 * accepted, filed, file/film number). Both kinds of row sit in one `<tbody>`, under a header row.
 */
export interface TwoRowFiling {
  company: string;
  form: string;
  accession: string;
  description: string;
}

export const TWO_ROW_FILINGS: TwoRowFiling[] = [
  { company: "Alpha Finance Corp. (0000000001) (Filer)", form: "424B2", accession: "0000000001-26-000001", description: "Prospectus supplement" },
  { company: "Beta Holdings Ltd (0000000002) (Filer)", form: "8-K", accession: "0000000002-26-000002", description: "Current report" },
  { company: "Gamma Capital Inc. (0000000003) (Filer)", form: "10-Q", accession: "0000000003-26-000003", description: "Quarterly report" },
  { company: "Delta Trust (0000000004) (Filer)", form: "424B2", accession: "0000000004-26-000004", description: "Prospectus supplement" },
  { company: "Epsilon Energy plc (0000000005) (Filer)", form: "S-1", accession: "0000000005-26-000005", description: "Registration statement" },
  { company: "Zeta Bank N.A. (0000000006) (Filer)", form: "4", accession: "0000000006-26-000006", description: "Statement of changes in beneficial ownership" },
];

export const twoRowCompanyPath = (f: TwoRowFiling) => `/two-row-filings/company/${f.accession.slice(0, 10)}`;
export const twoRowIndexPath = (f: TwoRowFiling) => `/two-row-filings/index/${f.accession}.htm`;

export function twoRowPage(): string {
  const rows = TWO_ROW_FILINGS.map(
    (f, i) => `<tr><td bgcolor="#E6E6E6" colspan="6"><a href="${twoRowCompanyPath(f)}">${f.company}</a></td></tr>
<tr><td>${f.form}</td><td><a href="${twoRowIndexPath(f)}">[html]</a><a href="${twoRowIndexPath(f)}.txt">[text]</a></td><td class="small">${f.description} Accession Number ${f.accession}</td><td>2026-12-08 13:4${i}:40</td><td>2026-12-08</td><td>001-${i}0000 2616${i}</td></tr>`,
  ).join("\n");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Latest filings (two rows each)</title>
<style>body { font-family: system-ui, sans-serif; margin: 2rem; } td, th { padding: .2rem .5rem; } .small { font-size: .8rem; }</style></head>
<body><div>
<table><tr><td>Latest filings</td></tr></table>
<table><tbody>
<tr><th>Form</th><th>Format</th><th>Description</th><th>Accepted</th><th>Filed</th><th>File/Film No</th></tr>
${rows}
</tbody></table>
</div></body></html>`;
}
