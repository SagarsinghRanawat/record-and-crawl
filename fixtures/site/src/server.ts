/**
 * Local fixture site that copies the typical filings pattern:
 *   /markets  → the "Company filings" tile appears after a delay (as on JS-heavy market sites)
 *   /filings  → list rendered client-side from /api/filings, paginated with a "Next page" control (no navigation)
 *   /api/filings?page=N → the same data as JSON (for API detection later)
 *   /docs/<id>.pdf → tiny valid PDFs
 *   /registry/company/00000001/filing-history?page=N → registry-style table pattern (see registry.ts)
 *   /notices → a single-page list of notice cards, no pagination (see notices.ts); linked from a hover menu on /markets
 *   /filings-feed?start=N → sec.gov-shaped list with input-button Previous/Next controls whose position shifts (see feed.ts)
 *   /markup → text and attribute values that look like HTML; the recorder toolbar must show them as plain text
 *   /two-row-filings → sec.gov-shaped table with TWO rows per filing: a company row, then the filing row (see two-row.ts)
 *   /survey-notices?survey=1 → a list with a survey pop-up that shows only with the parameter (see survey.ts)
 *   /hostile-notices?page=N → a list whose scripts attack the recorder, with elements an agent must not mark (see hostile.ts)
 *   /search-notices?q=…&type=… → a cookie notice, a search form and things an agent must leave alone (see search.ts)
 *   /search-notices?types=on-open → the same, with a drop-down that loads its options when it is opened
 *   /announcements → tables in tabs whose ids change for every new session, with rows marked up differently (see announcements.ts)
 *   /announcement-cards?class=stable → the same announcements as cards, whose id (and, without `class`, class) changes
 *   /announcement-cards?until=N → the announcements are on the first N visits to such an address only
 *   /untidy-notices → entries whose markup is hard to quote: line breaks, scripts and very long texts (see untidy.ts)
 *   /untidy-notices?around=heavy → the same, inside elements that are just as hard
 *   /refused → 403, with a title that is hard to quote
 *   /refused-once?visit=<name> → 403 for the first visit under that name, then the notices: as a website that refuses the
 *     hidden browser and serves the visible one, without depending on a real window; with &announcements=1 it then leads
 *     to /announcements
 *   /notice-copies?above=…&late=1 → a list, and another one above it with the same titles (see copies.ts)
 *   /varied-cards?page=2&names=no → cards that are not built alike, and a list of related ones below them (see varied-cards.ts)
 * No dependencies; every automated test of the recorder/executor runs against this, never a real website.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { announcementCardsPage, announcementsPage } from "./announcements.js";
import { copiesPage } from "./copies.js";
import { FILINGS, filingsPage, TOTAL_PAGES } from "./data.js";
import { feedPage } from "./feed.js";
import { hostilePage } from "./hostile.js";
import { NOTICES, noticesPage } from "./notices.js";
import { twoRowPage } from "./two-row.js";
import { searchPage } from "./search.js";
import { surveyPage } from "./survey.js";
import { refusalPage, untidyPage } from "./untidy.js";
import { variedCardsPage } from "./varied-cards.js";
import { REGISTRY_COMPANY, REGISTRY_FILINGS, REGISTRY_TOTAL_PAGES, registryPage } from "./registry.js";

export interface FixtureSiteOptions {
  port?: number;
  /** Delay before the filings tile appears on /markets (ms). */
  tileDelayMs?: number;
  /** Delay of the JSON API (ms), so lists render after the page loads. */
  apiDelayMs?: number;
}

export interface FixtureSite {
  url: string;
  close(): Promise<void>;
}

const page = (title: string, body: string, script = "") => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${title}</title>
<style>
  body { font-family: system-ui, sans-serif; margin: 2rem; max-width: 60rem; }
  .tiles { display: flex; gap: 1rem; margin-top: 1rem; }
  .tile { display: block; padding: 1.5rem; border: 1px solid #ccc; border-radius: 8px; text-decoration: none; color: #123; }
  .filings-list { list-style: none; padding: 0; }
  .filing { display: grid; grid-template-columns: 2fr 1.5fr 1fr 6rem; gap: 1rem; padding: .5rem 0; border-bottom: 1px solid #eee; }
  .badge { font-size: .8rem; background: #eef; border-radius: 4px; padding: 0 .4rem; }
  .pager { margin-top: 1rem; display: flex; gap: 1rem; align-items: center; }
  [aria-disabled="true"] { color: #aaa; pointer-events: none; }
  nav { display: flex; gap: 1rem; align-items: center; }
  .menu { position: relative; }
  .submenu { display: none; position: absolute; left: 0; top: 100%; margin: 0; padding: .5rem 1rem; list-style: none; background: #fff; border: 1px solid #ccc; min-width: 10rem; }
  .menu:hover .submenu { display: block; }
</style></head>
<body>${body}${script ? `<script>${script}</script>` : ""}</body></html>`;

function markets(tileDelayMs: number): string {
  return page(
    "Markets",
    `<header><h1>Markets</h1><nav><a href="/markets">Home</a>
       <span class="menu"><button type="button" aria-haspopup="true">Publications ▾</button>
         <ul class="submenu"><li><a href="/notices" data-testid="notices-link">Notices</a></li></ul></span>
       <span class="data-menu"><button type="button" data-testid="data-menu">Data ▾</button></span></nav></header>
     <main><h2>Browse</h2><div class="tiles" id="tiles">
       <a class="tile" href="#" data-testid="indices-tile">Indices</a>
     </div></main>`,
    // The "Data" menu is built by script a moment after the pointer reaches it and removed when it leaves the nav, like
    // sgx.com's header menu: its links do not exist until the hover, the button does not say it opens a popup, and the
    // delay means the pointer has already come to rest on the button before the links appear.
    `(function () {
       var nav = document.querySelector("header nav");
       var button = document.querySelector("[data-testid=data-menu]");
       var timer = 0;
       button.addEventListener("mouseenter", function () {
         clearTimeout(timer);
         timer = setTimeout(function () {
           if (document.getElementById("data-panel")) return;
           var panel = document.createElement("div");
           panel.id = "data-panel";
           panel.innerHTML = '<ul><li><a href="/two-row-filings" data-testid="data-link">Two-row filings</a></li></ul>';
           nav.appendChild(panel);
         }, 300);
       });
       nav.addEventListener("mouseleave", function () {
         clearTimeout(timer);
         var panel = document.getElementById("data-panel");
         if (panel) panel.remove();
       });
     })();
     setTimeout(function () {
       var tiles = document.getElementById("tiles");
       var a = document.createElement("a");
       a.className = "tile"; a.href = "/filings"; a.setAttribute("data-testid", "filings-tile");
       a.textContent = "Company filings";
       tiles.appendChild(a);
       var b = document.createElement("a");
       b.className = "tile"; b.href = "#"; b.setAttribute("data-testid", "bonds-tile"); b.textContent = "Bonds";
       tiles.appendChild(b);
     }, ${tileDelayMs});`,
  );
}

/** Page text and attribute values that contain markup and entities, as text the toolbar shows back to the person. */
function markup(): string {
  return page(
    "Markup",
    `<h1>Markup</h1>
     <p id="note" data-note="&lt;b&gt;x&lt;/b&gt; &amp;amp; &quot;q&quot;">Price &lt;img src=x&gt; &amp;amp; more</p>`,
  );
}

function filings(): string {
  return page(
    "Company filings",
    `<header><h1>Company filings</h1></header>
     <main>
       <ul class="filings-list" aria-label="Filings"></ul>
       <div class="pager">
         <span class="page-info"></span>
         <a class="next" href="#" aria-label="Next page">Next ›</a>
       </div>
     </main>`,
    `var current = 1;
     function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return {"&":"&amp;","<":"&lt;",">":"&gt;","\\"":"&quot;"}[c]; }); }
     function load(n) {
       fetch("/api/filings?page=" + n).then(function (r) { return r.json(); }).then(function (res) {
         current = res.page;
         document.querySelector(".filings-list").innerHTML = res.data.map(function (f) {
           return '<li class="filing" data-filing-id="' + esc(f.id) + '">' +
             '<a class="title" href="' + esc(f.file.url) + '">' + esc(f.name) + '</a>' +
             '<span class="company">' + esc(f.issuer.name) + '</span>' +
             '<time datetime="' + esc(f.date) + '">' + esc(f.displayDate) + '</time>' +
             '<span class="badge">' + esc(f.category) + '</span></li>';
         }).join("");
         document.querySelector(".page-info").textContent = "Page " + res.page + " of " + res.totalPages;
         var next = document.querySelector(".next");
         next.setAttribute("aria-disabled", res.page >= res.totalPages ? "true" : "false");
       });
     }
     document.querySelector(".next").addEventListener("click", function (e) {
       e.preventDefault();
       if (this.getAttribute("aria-disabled") !== "true") load(current + 1);
     });
     load(1);`,
  );
}

/** Smallest well-formed single-page PDF, labelled with the filing id. */
function pdf(id: string): Buffer {
  const text = `(${id})`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 144] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${`BT /F1 18 Tf 20 70 Td ${text} Tj ET`.length} >>\nstream\nBT /F1 18 Tf 20 70 Td ${text} Tj ET\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((o, i) => {
    offsets.push(Buffer.byteLength(out));
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  out += offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("");
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

function send(res: ServerResponse, status: number, type: string, body: string | Buffer) {
  res.writeHead(status, { "content-type": type, "cache-control": "no-store" });
  res.end(body);
}

/** This same server under its other name: to a browser, 127.0.0.1 and localhost are two different websites. */
function otherSiteOf(req: IncomingMessage): string {
  return `http://localhost:${req.socket.localPort}`;
}

/** Serves the announcement pages, counting their sessions: a browser with the page's cookie is a session seen before. */
function announcementsServer(): (req: IncomingMessage, res: ServerResponse) => void {
  let sessions = 0;
  let limitedVisits = 0;
  return (req, res) => {
    const { pathname, searchParams: query } = new URL(req.url ?? "/", "http://fixture.local");
    const knownSession = /announcements=(\d+)/.exec(req.headers.cookie ?? "")?.[1];
    const session = knownSession === undefined ? sessions++ : Number(knownSession);
    const sessionsPerEdition = Number(query.get("shared") ?? 1);
    res.setHeader("set-cookie", `announcements=${session}`);
    const edition = Math.floor(session / sessionsPerEdition);
    const isWithdrawn = query.has("until") && ++limitedVisits > Number(query.get("until"));
    const html =
      pathname === "/announcement-cards"
        ? announcementCardsPage(edition, { hasStableClass: query.get("class") === "stable", isWithdrawn })
        : announcementsPage(edition, Number(query.get("older") ?? 0));
    send(res, 200, "text/html; charset=utf-8", html);
  };
}

/** Refuses the first visit under each name, and serves the notices to every later one. */
function refusingOnceServer(): (req: IncomingMessage, res: ServerResponse) => void {
  const visited = new Set<string>();
  return (req, res) => {
    const { searchParams } = new URL(req.url ?? "/", "http://fixture.local");
    const visit = searchParams.get("visit") ?? "";
    if (visited.has(visit) && searchParams.has("announcements")) res.writeHead(302, { location: "/announcements" }).end();
    else if (visited.has(visit)) send(res, 200, "text/html; charset=utf-8", noticesPage());
    else send(res, 403, "text/html; charset=utf-8", refusalPage());
    visited.add(visit);
  };
}

export async function startFixtureSite(opts: FixtureSiteOptions = {}): Promise<FixtureSite> {
  const tileDelayMs = opts.tileDelayMs ?? 400;
  const apiDelayMs = opts.apiDelayMs ?? 150;
  const serveAnnouncements = announcementsServer();
  const serveRefusingOnce = refusingOnceServer();

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://fixture.local");
    const path = url.pathname;
    if (path === "/") {
      res.writeHead(302, { location: "/markets" });
      res.end();
    } else if (path === "/markets") send(res, 200, "text/html; charset=utf-8", markets(tileDelayMs));
    else if (path === "/filings") send(res, 200, "text/html; charset=utf-8", filings());
    else if (path === "/api/filings") {
      const n = Math.min(Math.max(1, Number(url.searchParams.get("page") ?? 1) || 1), TOTAL_PAGES);
      const body = JSON.stringify({
        page: n,
        totalPages: TOTAL_PAGES,
        total: FILINGS.length,
        data: filingsPage(n).map((f) => ({
          id: f.id,
          name: f.name,
          date: f.date,
          displayDate: f.displayDate,
          category: f.category,
          issuer: { name: f.issuer },
          file: { url: f.file },
        })),
      });
      setTimeout(() => send(res, 200, "application/json", body), apiDelayMs);
    } else if (/^\/docs\/F-\d{4}-\d{4}\.pdf$/.test(path)) {
      const id = path.slice("/docs/".length, -".pdf".length);
      if (FILINGS.some((f) => f.id === id)) send(res, 200, "application/pdf", pdf(id));
      else send(res, 404, "text/plain", "not found");
    } else if (path === "/notices") send(res, 200, "text/html; charset=utf-8", noticesPage());
    else if (path === "/filings-feed") send(res, 200, "text/html; charset=utf-8", feedPage(Number(url.searchParams.get("start") ?? 0)));
    else if (path === "/announcements" || path === "/announcement-cards") serveAnnouncements(req, res);
    else if (path === "/untidy-notices") send(res, 200, "text/html; charset=utf-8", untidyPage(url.searchParams.get("around") === "heavy"));
    else if (path === "/varied-cards") {
      send(res, 200, "text/html; charset=utf-8", variedCardsPage(Number(url.searchParams.get("page") ?? 1), url.searchParams.get("names") !== "no"));
    } else if (path === "/refused") send(res, 403, "text/html; charset=utf-8", refusalPage());
    else if (path === "/refused-once") serveRefusingOnce(req, res);
    else if (path === "/notice-copies") {
      send(res, 200, "text/html; charset=utf-8", copiesPage(url.searchParams.get("above"), url.searchParams.has("late")));
    }
    else if (path === "/two-row-filings") send(res, 200, "text/html; charset=utf-8", twoRowPage());
    else if (path === "/survey-notices") send(res, 200, "text/html; charset=utf-8", surveyPage(url.searchParams.get("survey") === "1"));
    else if (path === "/search-notices") send(res, 200, "text/html; charset=utf-8", searchPage(url.searchParams));
    else if (path === "/hostile-notices") {
      send(res, 200, "text/html; charset=utf-8", hostilePage(Number(url.searchParams.get("page") ?? 1), otherSiteOf(req)));
    } else if (path === "/markup") send(res, 200, "text/html; charset=utf-8", markup());
    else if (/^\/docs\/notices\/N-\d{4}\.pdf$/.test(path)) {
      const id = path.slice("/docs/notices/".length, -".pdf".length);
      if (NOTICES.some((n) => n.id === id)) send(res, 200, "application/pdf", pdf(id));
      else send(res, 404, "text/plain", "not found");
    } else if (path === `/registry/company/${REGISTRY_COMPANY}/filing-history`) {
      const n = Number(url.searchParams.get("page") ?? 1) || 1;
      if (n < 1 || n > REGISTRY_TOTAL_PAGES) send(res, 404, "text/plain", "not found");
      else send(res, 200, "text/html; charset=utf-8", registryPage(n));
    } else if (path.startsWith(`/registry/company/${REGISTRY_COMPANY}/filing-history/`) && path.endsWith("/document")) {
      const docId = path.split("/")[5];
      if (REGISTRY_FILINGS.some((f) => f.docId === docId)) send(res, 200, "application/pdf", pdf(docId!));
      else send(res, 404, "text/plain", "not found");
    } else send(res, 404, "text/plain", "not found");
  });

  await new Promise<void>((resolve) => server.listen(opts.port ?? 0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((e) => (e ? reject(e) : resolve()));
      }),
  };
}
