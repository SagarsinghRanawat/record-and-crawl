/**
 * Announcement tables in tabs, shaped like an exchange's investor-relations page (nseindia.in, 2026-12-24):
 *   - the tab panels get a new generated id and class on every load, so a selector built on one finds nothing in a Replay;
 *   - the newest rows wrap their values in extra <span>s that the older rows do not have;
 *   - a subject can hold a link of its own, which is not the attachment;
 *   - every other edition puts another table, in the same kind of tab, above it: its position finds the wrong table.
 * A browser that comes back with the page's cookie gets the ids it had, so only a fresh session shows that they change.
 * With `?shared=N`, N new sessions in a row get the same ids, as from a copy kept by a CDN.
 * With `?older=N` the table is N rows longer: the real one has 151.
 */
export interface Announcement {
  subject: string;
  date: string;
  /** Missing when the announcement has no attachment. */
  file?: string;
  size: string;
  /** How the site's editor happened to paste the row. */
  markup: "wrapped" | "plain" | "linked-subject";
}

export const ANNOUNCEMENTS: readonly Announcement[] = [
  { subject: "Notice about a material subsidiary", date: "18-Dec-2026", file: "A-0001", size: "392KB", markup: "wrapped" },
  { subject: "Investor meeting on 15 December", date: "09-Dec-2026", file: "A-0002", size: "287KB", markup: "wrapped" },
  { subject: "Investor presentation", date: "03-Nov-2026", file: "A-0003", size: "1.2MB", markup: "plain" },
  { subject: "Outcome of the board meeting", date: "03-Nov-2026", file: "A-0004", size: "640KB", markup: "linked-subject" },
  { subject: "Trading window closed", date: "30-Oct-2026", size: "-", markup: "linked-subject" },
  { subject: "Notice of the board meeting", date: "27-Oct-2026", file: "A-0005", size: "118KB", markup: "plain" },
];

const olderAnnouncements = (count: number): Announcement[] =>
  Array.from({ length: count }, (_, i) => ({ subject: `Older notice ${i + 1}`, date: "01-Sep-2026", file: `A-1${i}`, size: "75KB", markup: "plain" }));

const ARCHIVED: readonly Announcement[] = [
  { subject: "Archived notice", date: "02-Jan-2024", file: "A-9001", size: "90KB", markup: "plain" },
  { subject: "Another archived notice", date: "01-Jan-2024", file: "A-9002", size: "91KB", markup: "plain" },
];

/** One has no digits and one reads like a name: nothing in an id's spelling tells that it changes. */
const GENERATED_IDS = ["kqzvbnwtrxp", "lg60esjglrg", "sidebar"] as const;

export const announcementPath = (file: string) => `/announcements/${file}.pdf`;

function subjectCell({ markup, subject }: Announcement): string {
  if (markup === "wrapped") return `<p><span data-teams="true">${subject}</span></p>`;
  if (markup === "linked-subject") return `<p><a href="/announcements/related.pdf"><span><span>${subject}</span></span></a></p>`;
  return `<p>${subject}</p>`;
}

function row(announcement: Announcement): string {
  const { date, file, markup, size } = announcement;
  const sizeCell = markup === "wrapped" ? `<span><span>${size}</span></span>` : size;
  const attachment = file ? `<a href="${announcementPath(file)}" target="_blank"><img alt="application/pdf" width="18" height="18"></a>` : "";
  return `<tr><td>${subjectCell(announcement)}</td><td>${date}</td><td>${attachment}&nbsp;</td><td>${sizeCell}</td></tr>`;
}

const table = (announcements: readonly Announcement[]) => `<table border="1"><tbody>
<tr><th>Subject</th><th>Announcement Date</th><th>Attachment</th><th>File Size</th></tr>
${announcements.map(row).join("\n")}
</tbody></table>`;

const CONTACTS_TAB = `<div class="tab-content"><div class="tab-pane active"><div><table border="1"><tbody>
<tr><th>Office</th><th>Opening Date</th><th>Map</th><th>Staff</th></tr>
<tr><td>North</td><td>01-Jan-2020</td><td><a href="/announcements/north.pdf">map</a></td><td>12</td></tr>
<tr><td>South</td><td>01-Feb-2021</td><td><a href="/announcements/south.pdf">map</a></td><td>9</td></tr>
</tbody></table></div></div></div>`;

/** `edition` picks the generated ids: the next one has others. */
export function announcementsPage(edition: number, olderRows: number): string {
  const id = `tab-${GENERATED_IDS[edition % GENERATED_IDS.length]}`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Announcements</title>
<style>body { font-family: system-ui, sans-serif; margin: 2rem; } td, th { padding: .3rem .6rem; } .tab-pane:not(.active) { display: none; }</style></head>
<body><h1>Announcements</h1>
<nav><a role="tab" href="#${id}-0">Board Meetings</a> <a role="tab" href="#${id}-1">Archives</a></nav>
${edition % 2 ? CONTACTS_TAB : ""}
<div class="tab-content">
<div class="tab-pane active" id="${id}-0" role="tabpanel"><div class="${id}-first">${table([...ANNOUNCEMENTS, ...olderAnnouncements(olderRows)])}</div></div>
<div class="tab-pane" id="${id}-1" role="tabpanel"><div class="${id}-second">${table(ARCHIVED)}</div></div>
</div></body></html>`;
}
