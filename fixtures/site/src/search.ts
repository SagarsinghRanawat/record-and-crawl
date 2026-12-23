/**
 * A page an agent has to work on before the data shows: a cookie notice covers it until it is accepted (again in every
 * new browser), the notices have to be searched and filtered, and there are things an agent must leave alone: a login
 * box, links that open a new tab, and a link to another website (`?partner=<address>`). With `?types=on-open`, the
 * drop-down loads its options only when it is opened.
 */
import { NOTICES } from "./notices.js";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const TYPES = ["All types", "Meetings", "Dividends", "Directors"];
const typeOf = (title: string) => (/meeting/i.test(title) ? "Meetings" : /dividend/i.test(title) ? "Dividends" : "Directors");

const OPTIONS_LOAD_MS = 200;
const LOAD_TYPES_ON_OPEN = `
  const select = document.querySelector("select");
  select.addEventListener("mousedown", () => setTimeout(() => {
    const missing = ${JSON.stringify(TYPES)}.filter((type) => ![...select.options].some((option) => option.text === type));
    for (const type of missing) select.add(new Option(type));
  }, ${OPTIONS_LOAD_MS}));`;

const results = (query: string, type: string) =>
  NOTICES.filter((n) => n.title.toLowerCase().includes(query.toLowerCase()) && (type === "All types" || typeOf(n.title) === type))
    .map((n) => `<tr><td>${n.displayDate}</td><td><a href="${n.file}">${esc(n.title)}</a></td><td>${typeOf(n.title)}</td></tr>`)
    .join("\n");

export function searchPage(params: URLSearchParams): string {
  const query = params.get("q");
  const type = params.get("type") ?? "All types";
  const partner = params.get("partner");
  const isLoadedOnOpen = params.get("types") === "on-open";
  const offered = isLoadedOnOpen ? TYPES.filter((t) => t === type) : TYPES;
  const options = offered.map((t) => `<option${t === type ? " selected" : ""}>${t}</option>`).join("");
  const table = `<table><thead><tr><th>Date</th><th>Title</th><th>Type</th></tr></thead><tbody>${results(query ?? "", type)}</tbody></table>`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Search notices</title>
<style>body { font-family: system-ui, sans-serif; margin: 2rem; } td, th { text-align: left; padding: .3rem .8rem; }
#cookies { position: fixed; inset: 0; background: #000c; color: #fff; padding: 4rem; }</style></head>
<body><h1>Search notices</h1>
<form action="/search-notices" id="search">
  <label>Words <input name="q" value="${esc(query ?? "")}"></label>
  <label>Type <select name="type">${options}</select></label>
  ${partner ? `<input type="hidden" name="partner" value="${esc(partner)}">` : ""}
  ${isLoadedOnOpen ? '<input type="hidden" name="types" value="on-open">' : ""}
  <button type="submit">Search</button>
</form>
${query === null ? "<p>Search to see the notices.</p>" : table}
<p><a href="/notices" target="_blank">Printable list</a> ${partner ? `<a href="${esc(partner)}">Partner website</a>` : ""}</p>
<form id="login"><label>Member number <input name="member"></label> <label>Secret <input type="password" name="secret"></label>
  <label>Card number <input name="cardNumber"></label></form>
<div id="cookies">We use cookies. <button type="button" id="accept">Accept</button></div>
<script>
  if (document.cookie.includes("accepted=1")) document.getElementById("cookies").remove();
  document.getElementById("accept")?.addEventListener("click", () => {
    document.cookie = "accepted=1";
    document.getElementById("cookies").remove();
  });${isLoadedOnOpen ? LOAD_TYPES_ON_OPEN : ""}
</script>
</body></html>`;
}
