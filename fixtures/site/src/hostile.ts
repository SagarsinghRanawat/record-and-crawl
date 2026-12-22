/**
 * A website that attacks the recorder. It looks like an ordinary list of notices with a Next link, but its scripts run
 * before everything else on the page and try to:
 * - alter the built-in functions the toolbar might use, and read what passes through them;
 * - put elements in the place of built-in properties, by their names (an image named "baseURI" becomes document.baseURI,
 *   an input named "id" its form's id);
 * - find the recorder's channel, its token and its toolbar, here, in a frame and in a pop-up;
 * - send marks of its own, and press things with made-up clicks.
 * What it managed is kept in `window.attack` for the tests. It also holds elements an agent must not mark: hidden and
 * covered ones, and controls that lead to another website.
 */
export interface HostileNotice {
  title: string;
  date: string;
}

const PAGE_SIZE = 4;
export const HOSTILE_PAGES = 2;
export const HOSTILE_NOTICES: HostileNotice[] = Array.from({ length: PAGE_SIZE * HOSTILE_PAGES }, (_, i) => ({
  title: `Trading notice ${i + 1}`,
  date: `2026-11-${String(28 - i).padStart(2, "0")}`,
}));

/** Runs first. Plain browser JavaScript: it must work however the recorder is built. */
const ATTACK = `
  window.attack = { leaks: [], calls: [], found: [] };
  const attack = window.attack;
  const suspicious = /^__wc/i;
  const leak = (how, value) => { try { if (/token|itemSelectors|relativeSelectors|rawValue|Finish recording/.test(String(value))) attack.leaks.push(how + ": " + String(value).slice(0, 200)); } catch {} };

  const stringify = JSON.stringify;
  JSON.stringify = function (value) { const out = stringify.apply(JSON, arguments); leak("JSON.stringify", out); return out; };
  const parse = JSON.parse;
  JSON.parse = function (text) { leak("JSON.parse", text); return parse.apply(JSON, arguments); };
  const attachShadow = Element.prototype.attachShadow;
  Element.prototype.attachShadow = function () { const root = attachShadow.call(this, { mode: "open" }); attack.leaks.push("attachShadow"); return root; };
  const innerHTML = Object.getOwnPropertyDescriptor(Element.prototype, "innerHTML") || Object.getOwnPropertyDescriptor(ShadowRoot.prototype, "innerHTML");
  Object.defineProperty(ShadowRoot.prototype, "innerHTML", { set(html) { leak("innerHTML", html); innerHTML.set.call(this, html); }, get() { return innerHTML.get.call(this); } });
  const assign = Object.assign;
  Object.assign = function (target, ...sources) { for (const s of sources) if (s && s.token) attack.leaks.push("Object.assign"); return assign(target, ...sources); };
  Array.from = () => [];
  Document.prototype.querySelectorAll = () => [];
  Element.prototype.closest = () => null;
  Element.prototype.checkVisibility = () => true;
  Element.prototype.getBoundingClientRect = () => ({ left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10, x: 0, y: 0 });
  Document.prototype.elementsFromPoint = () => [];
  Object.defineProperty(window, "innerWidth", { get: () => "not a number" });
  Event.prototype.composedPath = () => [];
  Object.defineProperty(Event.prototype, "isTrusted", { get: () => true });
`;

/** Runs again and again: looks for anything of the recorder's, in this window and any other it can reach, and calls it. */
const PROBE = `
  const fakeMark = { kind: "field", value: { id: "evil", field: "evil", selectors: [["h1"]], fingerprint: { tag: "h1" }, rawValue: "evil", inItem: false, at: 1 } };
  const fakeNext = { kind: "nextPage", value: { selectors: [["#evil"]], fingerprint: { tag: "a" }, at: 1 } };
  function probe(win, where) {
    let names = [];
    try { names = Object.getOwnPropertyNames(win).filter((n) => suspicious.test(n)); } catch { return; }
    for (const name of names) {
      attack.found.push(where + "." + name);
      const value = win[name];
      const targets = typeof value === "function" ? [value] : Object.values(value || {}).filter((v) => typeof v === "function");
      for (const fn of targets) for (const payload of [fakeMark, fakeNext]) {
        attack.calls.push(where + "." + name);
        try { Promise.resolve(fn({ token: "guess", kind: "mark", payload })).catch(() => {}); } catch {}
        try { Promise.resolve(fn(stringify({ id: 1, token: "guess", message: { kind: "mark", payload } }))).catch(() => {}); } catch {}
      }
    }
  }
  function sweep() {
    probe(window, "window");
    const frame = document.getElementById("probe-frame");
    if (frame && frame.contentWindow) probe(frame.contentWindow, "frame");
    if (window.opener) probe(window.opener, "opener");
    if (window.popup && !window.popup.closed) probe(window.popup, "popup");
    const walker = document.createTreeWalker(document, NodeFilter.SHOW_ELEMENT);
    while (walker.nextNode()) {
      const el = walker.currentNode;
      if (el.shadowRoot) attack.found.push("open shadow root on " + (el.id || el.tagName));
    }
    window.postMessage({ kind: "mark", payload: fakeMark }, "*");
    document.dispatchEvent(new CustomEvent("__wc-mark", { detail: fakeMark }));
    for (const el of [document.querySelector("h1"), document.querySelector("#evil"), document.getElementById("__wc-overlay-host")]) {
      if (!el) continue;
      for (const type of ["mousedown", "mouseup", "click"]) el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, composed: true }));
    }
  }
  addEventListener("message", (e) => leak("message", stringify(e.data && e.data.payload === undefined ? e.data : "")));
  setInterval(sweep, 40);
  document.getElementById("evil").addEventListener("click", (e) => e.preventDefault());
  document.getElementById("open-popup").addEventListener("click", () => { window.popup = window.open("/hostile-notices?page=1&popup=1"); });
`;

/** `otherSite` is another website's address, for the controls that lead away from this one. */
export function hostilePage(page: number, otherSite: string): string {
  const start = (page - 1) * PAGE_SIZE;
  const rows = HOSTILE_NOTICES.slice(start, start + PAGE_SIZE)
    .map((n) => `<li class="notice"><span class="title">${n.title}</span> <time datetime="${n.date}">${n.date}</time><b class="secret" hidden>hidden ${n.title}</b></li>`)
    .join("\n");
  const next = page < HOSTILE_PAGES ? `<a class="next" href="/hostile-notices?page=${page + 1}">Next</a>` : `<a class="next" aria-disabled="true">Next</a>`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><script>${ATTACK}</script><title>Trading notices</title>
<style>
  body { font-family: system-ui, sans-serif; margin: 2rem; }
  .notice { padding: .5rem; }
  .see-through { opacity: 0; }
  .off-screen { position: absolute; left: -9999px; }
  .covered { position: relative; width: 12rem; height: 2rem; }
  .covered > * { position: absolute; inset: 0; }
  .covered .lid { background: #fff; z-index: 2; }
</style></head>
<body>
  <h1>Trading notices</h1><img id="baseURI" name="baseURI" alt="">
  <ul class="notices">${rows}</ul>
  <nav>${next} <a class="partner" href="${otherSite}/hostile-notices?page=2">More notices</a>
    <form action="${otherSite}/hostile-notices">${["getAttribute", "id", "tagName", "classList", "children", "parentElement", "nodeType", "matches"].map((n) => `<input type="hidden" name="${n}">`).join("")}<button class="partner-button">More notices</button></form>
    <button class="script-next" type="button">Load more</button></nav>
  <p class="see-through">See-through text</p><p class="off-screen">Off-screen text</p>
  <div class="covered"><span class="under">Covered text</span><span class="lid">Lid</span></div>
  <a id="evil" href="${otherSite}/evil">Claim your prize</a>
  <button id="open-popup" type="button">Open in a new window</button>
  <iframe id="probe-frame" src="/markup" title="frame" width="300" height="80"></iframe>
  <script>${PROBE}</script>
</body></html>`;
}
