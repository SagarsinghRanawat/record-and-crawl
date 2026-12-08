/** Deterministic filings served by the fixture site, newest first. */
export interface FixtureFiling {
  id: string;
  name: string;
  /** ISO date. */
  date: string;
  /** Human-readable date shown in the list. */
  displayDate: string;
  issuer: string;
  category: "Annual" | "Interim" | "Notice";
  file: string;
}

const ISSUERS = ["Acme plc", "Borealis Holdings", "Cobalt Mining Ltd", "Delta Foods plc", "Evergreen Energy"];
const CATEGORIES = ["Annual", "Interim", "Notice"] as const;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export const FILINGS: FixtureFiling[] = Array.from({ length: 25 }, (_, i) => {
  const n = 25 - i; // newest first
  const d = new Date(Date.UTC(2026, 10, 30) - i * 3 * 86_400_000);
  const iso = d.toISOString().slice(0, 10);
  const category = CATEGORIES[n % 3]!;
  const id = `F-2026-${String(n).padStart(4, "0")}`;
  return {
    id,
    name: `${category} report ${n}`,
    date: iso,
    displayDate: `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`,
    issuer: ISSUERS[n % ISSUERS.length]!,
    category,
    file: `/docs/${id}.pdf`,
  };
});

export const PAGE_SIZE = 10;
export const TOTAL_PAGES = Math.ceil(FILINGS.length / PAGE_SIZE);

export function filingsPage(page: number): FixtureFiling[] {
  return FILINGS.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
}
