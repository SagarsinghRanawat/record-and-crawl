/*
 * Injected into every page of a recording session, in a JavaScript world of its own (see src/world.ts): it shares the
 * page's elements with the website, but none of its JavaScript. Plain browser JS, no build step.
 *
 * - Record mode: reports click / change / Enter actions with several locator candidates + a fingerprint + a trimmed DOM snapshot.
 * - Annotation modes (toolbar, bottom-right): mark 2 list items, mark fields (with "parent" to widen the selection),
 *   mark the next-page control, pick the dedupe key, finish. The field form opens beside the clicked element.
 * - Once a list is marked, every entry it matches gets a dashed outline; saved fields show their row 1 and row 2 values.
 * - Optional coach panel (guided tutorial), rendered from views Node pushes. It sits beside what to click next, with an
 *   arrow and a pulsing ring (view.point), or above the toolbar when there is nothing to point at.
 * Node side: one channel taking { token, kind, payload }; kinds action, mark (may be refused), state, finish, stop,
 * coach (see src/channel.ts and src/session.ts). Node calls the functions in `__wcToolbar` (end of this file). Recording state (marks, mode) lives in Node so it survives navigations.
 */
(() => {
  // The configuration (with the Recording's token) and the channel exist only in this world, out of the website's
  // reach. They still go into the closure and off the window, so nothing else in this world uses them by accident.
  const CFG = window.__wcConfig || { selectorAttribute: "data-testid" };
  delete window.__wcConfig;
  const TOKEN = CFG.token;
  const CHANNEL = CFG.channel && typeof window[CFG.channel] === "function" ? window[CFG.channel] : null;
  if (CFG.channel) {
    try {
      delete window[CFG.channel];
    } catch {
      /* not removable: without the token it is useless anyway */
    }
  }

  if (window.top !== window || window.__wcRecorderLoaded) return;
  window.__wcRecorderLoaded = true;

  /** "custom": the user types each key; "filings": the filings field list (ADR 0002). */
  const SCHEMA = CFG.schema === "filings" ? "filings" : "custom";
  // The Field rules come from the format package (dsl `fieldRules()`), so a key accepted here is accepted in the
  // Workflow. Without them (no recorder session) every key is refused.
  const FIELDS = CFG.fields || { customKeyPattern: "(?!)", reserved: [], filingsFields: [], requiredFilingsFields: [], extraInfoPrefix: "", defaultDedupeKeys: [] };
  /** An agent chooses the selectors afterwards (ADR 0006): the rules made for tables are then off. */
  const AGENT_CHOOSES = CFG.agentChoosesSelectors === true;
  const CUSTOM_KEY = new RegExp(FIELDS.customKeyPattern);
  const HOST_ID = "__wc-overlay-host";
  const MAX_TEXT = 80;

  // ── Utilities ──────────────────────────────────────────────────────────────

  // An input named "id" or "children" stands in for that property on its form. These read the element's own.
  const ownGetter = (proto, name) => {
    const { get } = Object.getOwnPropertyDescriptor(proto, name);
    return (el) => get.call(el);
  };
  const idOf = ownGetter(Element.prototype, "id");
  const tagOf = ownGetter(Element.prototype, "tagName");
  const classesOf = ownGetter(Element.prototype, "classList");
  const childrenOf = ownGetter(Element.prototype, "children");
  const parentOf = ownGetter(Node.prototype, "parentElement");
  const attributeOf = (el, name) => Element.prototype.getAttribute.call(el, name);

  const isOverlay = (el) => !!el && (el.id === HOST_ID || (el.getRootNode && el.getRootNode().host && el.getRootNode().host.id === HOST_ID));
  const eventTarget = (e) => {
    const path = e.composedPath ? e.composedPath() : [e.target];
    if (path.some((n) => n && n.id === HOST_ID)) return null;
    return path.find((n) => n instanceof Element) || null;
  };
  const cleanText = (s) => (s || "").replace(/\s+/g, " ").trim();
  const visibleText = (el) => cleanText(el.innerText !== undefined ? el.innerText : el.textContent);
  /** What a control says: the `value` of an input button, else its text, else its aria-label. */
  const isInputButton = (el) => el.tagName === "INPUT" && ["button", "submit", "reset"].includes((el.getAttribute("type") || "").toLowerCase());
  const controlText = (el) => (isInputButton(el) ? cleanText(el.value) : "") || visibleText(el) || cleanText(el.getAttribute("aria-label"));
  /** Page or user text put into the toolbar's own HTML: always through this, so it shows as text. */
  const escapeHtml = (s) =>
    String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  const cssEscape = (s) => (window.CSS && CSS.escape ? CSS.escape(s) : String(s).replace(/[^a-zA-Z0-9_-]/g, "\\$&"));
  const attrValue = (s) => String(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"');

  // Ids/classes that look generated (hashes, long digit runs) make brittle selectors.
  // Classes that describe a passing state (the highlighted option, the open menu): a selector built on one matches
  // whatever is in that state at replay time, not the element the person chose.
  const STATE_CLASS = /(^|[-_])(active|selected|highlighted|hover|hovered|focus|focused|focus-visible|open|opened|current|checked|expanded|collapsed|visible|hidden|show|shown|disabled|pressed|loading|loaded)$|^(is|has)-|^ng-/i;
  const stableToken = (t) => !!t && t.length < 40 && !STATE_CLASS.test(t) && !/\d{3,}/.test(t) && !/^(css|sc|jsx|tw)-[a-z0-9]+$/i.test(t) && !/[A-Z0-9]{6,}/.test(t);

  const unique = (root, sel) => {
    try {
      return root.querySelectorAll(sel).length === 1;
    } catch {
      return false;
    }
  };

  // ── Locator candidates ─────────────────────────────────────────────────────

  const IMPLICIT_ROLES = { a: "link", button: "button", select: "combobox", textarea: "textbox", h1: "heading", h2: "heading", h3: "heading", h4: "heading", li: "listitem", nav: "navigation", img: "img" };

  function role(el) {
    const explicit = el.getAttribute("role");
    if (explicit) return explicit;
    const tag = el.tagName.toLowerCase();
    if (tag === "a") return el.hasAttribute("href") ? "link" : null;
    if (tag === "input") {
      const t = (el.getAttribute("type") || "text").toLowerCase();
      return { checkbox: "checkbox", radio: "radio", button: "button", submit: "button", search: "searchbox" }[t] || "textbox";
    }
    return IMPLICIT_ROLES[tag] || null;
  }

  function accessibleName(el) {
    const label = el.getAttribute("aria-label");
    if (label) return cleanText(label);
    const by = el.getAttribute("aria-labelledby");
    if (by) {
      const t = by.split(/\s+/).map((id) => document.getElementById(id)).filter(Boolean).map(visibleText).join(" ");
      if (t) return t;
    }
    if (el.id) {
      const lbl = document.querySelector(`label[for="${attrValue(el.id)}"]`);
      if (lbl) return visibleText(lbl);
    }
    const tag = el.tagName.toLowerCase();
    if (["a", "button", "h1", "h2", "h3", "h4", "li"].includes(tag) || el.getAttribute("role")) return visibleText(el);
    return cleanText(el.getAttribute("alt") || el.getAttribute("title") || el.getAttribute("placeholder") || "");
  }

  function ariaSelector(el) {
    const r = role(el);
    const name = accessibleName(el);
    if (!r || !name || name.length > MAX_TEXT) return null;
    const sel = `aria/${name}[role="${r}"]`;
    // Unique by role+name among same-role elements.
    const roleCandidates = document.querySelectorAll("a, button, input, select, textarea, h1, h2, h3, h4, li, nav, img, [role]");
    const same = Array.from(roleCandidates).filter((e) => !isOverlay(e) && role(e) === r && accessibleName(e) === name);
    return same.length === 1 ? sel : null;
  }

  function attrSelector(el, root) {
    const attr = CFG.selectorAttribute;
    if (!attr) return null;
    const v = el.getAttribute(attr);
    if (!v) return null;
    const sel = `[${attr}="${attrValue(v)}"]`;
    return unique(root, sel) ? sel : null;
  }

  function textSelector(el) {
    const t = visibleText(el);
    if (!t || t.length > MAX_TEXT) return null;
    const matches = Array.from(document.querySelectorAll("a, button, [role], h1, h2, h3, h4, label, span, li, td, th, p, div"))
      .filter((e) => !isOverlay(e) && visibleText(e) === t && !Array.from(e.children).some((c) => visibleText(c) === t));
    return matches.length === 1 && matches[0] === el ? `text/${t}` : null;
  }

  /** An input button pinned by what it says, e.g. `input[type="button"][value="Next 40"]`, when that is unique on the page. */
  function valueSelector(el) {
    if (!isInputButton(el)) return null;
    const v = el.getAttribute("value");
    if (!v || v.length > MAX_TEXT) return null;
    const sel = `input[type="${attrValue((el.getAttribute("type") || "").toLowerCase())}"][value="${attrValue(v)}"]`;
    return unique(document, sel) ? sel : null;
  }

  /**
   * What a CSS path may be built on, best first. A website can generate ids or classes anew on every load, and one load
   * cannot show which: so a path is saved in each form, and a Replay takes the first one that finds something.
   */
  const PATH_FORMS = ["ids", "classes", "position"];

  /** One step of a CSS path: tag + stable id/classes/attributes, plus :nth-of-type if needed among siblings. */
  function cssStep(el, preferUniqueIn, form) {
    const tag = tagOf(el).toLowerCase();
    const byId = form === "ids" && idOf(el) && stableToken(idOf(el)) ? `#${cssEscape(idOf(el))}` : null;
    if (byId && unique(document, byId)) return { sel: byId, anchored: true };
    const classes = Array.from(classesOf(el)).filter(stableToken).slice(0, 3).map((c) => `.${cssEscape(c)}`).join("");
    let sel = tag + classes;
    const attr = CFG.selectorAttribute && attributeOf(el, CFG.selectorAttribute);
    if (attr) sel = `${tag}[${CFG.selectorAttribute}="${attrValue(attr)}"]`;
    if (preferUniqueIn && unique(preferUniqueIn, sel)) return { sel, anchored: false };
    const parent = parentOf(el);
    if (parent) {
      const sameTag = Array.from(childrenOf(parent)).filter((c) => tagOf(c) === tagOf(el));
      const sameSel = Array.from(childrenOf(parent)).filter((c) => Element.prototype.matches.call(c, sel));
      if (sameSel.length > 1) sel += `:nth-of-type(${sameTag.indexOf(el) + 1})`;
    }
    return { sel, anchored: false };
  }

  /** The path of positions from `root` down to `el`: always the whole way, because a short one can match elsewhere on the next load. */
  function positionPath(el, root) {
    const parts = [];
    for (let cur = el; cur && cur !== root && cur !== document.documentElement; cur = parentOf(cur)) {
      const tag = tagOf(cur).toLowerCase();
      const sameTag = Array.from(childrenOf(parentOf(cur) || root)).filter((c) => tagOf(c) === tagOf(cur));
      parts.unshift(sameTag.length > 1 ? `${tag}:nth-of-type(${sameTag.indexOf(cur) + 1})` : tag);
    }
    return parts.join(" > ") || null;
  }

  /** Shortest CSS path from `root` (document or an element) that matches only `el`, built on what `form` allows. */
  function cssPath(el, root, form = "ids") {
    if (form === "position") return positionPath(el, root || document);
    const scope = root || document;
    const parts = [];
    let cur = el;
    while (cur && cur !== scope && cur instanceof Element && cur !== document.documentElement) {
      const step = cssStep(cur, scope, form);
      parts.unshift(step.sel);
      const candidate = parts.join(" > ");
      if (step.anchored || unique(scope, candidate)) {
        // Try to drop the middle of the chain for a shorter, sturdier selector.
        if (parts.length > 1 && unique(scope, `${parts[0]} ${parts[parts.length - 1]}`)) return `${parts[0]} ${parts[parts.length - 1]}`;
        return candidate;
      }
      cur = parentOf(cur);
    }
    return parts.join(" > ") || null;
  }

  function xpath(el) {
    const parts = [];
    let cur = el;
    while (cur && cur instanceof Element) {
      const attr = CFG.selectorAttribute && attributeOf(cur, CFG.selectorAttribute);
      const tag = tagOf(cur).toLowerCase();
      if (attr) {
        parts.unshift(`//${tag}[@${CFG.selectorAttribute}="${attr}"]`);
        break;
      }
      if (idOf(cur) && stableToken(idOf(cur))) {
        parts.unshift(`//*[@id="${idOf(cur)}"]`);
        break;
      }
      const sibs = parentOf(cur) ? Array.from(childrenOf(parentOf(cur))).filter((c) => tagOf(c) === tagOf(cur)) : [cur];
      parts.unshift(`/${tag}${sibs.length > 1 ? `[${sibs.indexOf(cur) + 1}]` : ""}`);
      cur = parentOf(cur);
    }
    return `xpath/${parts.join("")}`;
  }

  /** Candidates in order of expected stability. Each entry is a single-string selector (Recorder `Selector`). */
  function selectorsFor(el) {
    const out = [];
    const push = (s) => s && !out.some((o) => o[0] === s) && out.push([s]);
    push(attrSelector(el, document));
    push(ariaSelector(el));
    push(textSelector(el));
    push(valueSelector(el));
    PATH_FORMS.forEach((form) => push(cssPath(el, document, form)));
    push(xpath(el));
    return out;
  }

  /**
   * A selector that keeps a table value in its own column. Rows of one table can be marked up differently (a value wrapped
   * in a <span> in some, bare in others; a second link in another cell), so a tag alone finds nothing or another column.
   */
  function columnSelector(el, row, attribute) {
    const cell = el.closest("td, th");
    if (!cell || cell.parentElement !== row) return null;
    const tag = cell.tagName.toLowerCase();
    const position = Array.from(row.children).filter((c) => c.tagName === cell.tagName).indexOf(cell) + 1;
    const column = `${tag}:nth-of-type(${position})`;
    const isWholeCell = el === cell || (!attribute && visibleText(el) === visibleText(cell));
    return isWholeCell ? column : `${column} ${el.tagName.toLowerCase()}`;
  }

  /** Selectors for `el` relative to its List entry, checked to also find a matching element inside the other marked entry. */
  function relativeSelectors(el, { item: scopeEl, other: otherScope }, attribute) {
    if (el === scopeEl) return [];
    const findsOnly = (selector, isWanted) => {
      try {
        const found = scopeEl.querySelectorAll(selector);
        return found.length === 1 && isWanted(found[0]) && (!otherScope || !!otherScope.querySelector(selector));
      } catch {
        return false; // invalid selector
      }
    };
    const out = [];
    const push = (s) => s && !out.some((o) => o[0] === s) && findsOnly(s, (found) => found === el) && out.push([s]);
    const tag = el.tagName.toLowerCase();
    Array.from(el.classList).filter(stableToken).forEach((c) => push(`${tag}.${cssEscape(c)}`));
    Array.from(el.classList).filter(stableToken).forEach((c) => push(`.${cssEscape(c)}`));
    const column = AGENT_CHOOSES ? null : columnSelector(el, scopeEl, attribute);
    // Nothing looser may follow it: a row without this value must give no value, not one from another column.
    if (column && findsOnly(column, (found) => found.contains(el))) return [...out, [column]];
    Array.from(el.attributes)
      .filter((a) => a.name.startsWith("data-") || a.name === "itemprop" || a.name === "datetime")
      .forEach((a) => push(`${tag}[${a.name}]`));
    push(tag);
    PATH_FORMS.forEach((form) => push(cssPath(el, scopeEl, form)));
    return out;
  }

  /** The element of the other marked entry that holds the same Field as `el`. Null when none is there, or none is sure. */
  function inOtherEntry(el, { item, other }, selectors) {
    if (el === item) return other;
    const found = selectors.map(([selector]) => other.querySelector(selector));
    if (!AGENT_CHOOSES) return found[0];
    // A loose selector, such as a tag, can find another value here. Saved as a marked value, no right selector could give it.
    const samePlace = other.querySelector(`:scope > ${positionPath(el, item)}`);
    return found.every((candidate) => candidate === samePlace) ? samePlace : null;
  }

  function nearLabel(el) {
    let cur = el;
    for (let depth = 0; cur && depth < 6; depth++, cur = cur.parentElement) {
      let sib = cur.previousElementSibling;
      while (sib) {
        if (/^H[1-6]$/.test(sib.tagName) || sib.tagName === "LABEL" || sib.tagName === "LEGEND") return visibleText(sib).slice(0, MAX_TEXT);
        sib = sib.previousElementSibling;
      }
    }
    const h = document.querySelector("h1");
    return h ? visibleText(h).slice(0, MAX_TEXT) : undefined;
  }

  function fingerprint(el) {
    const keep = ["id", "class", "name", "href", "role", "type", "aria-label", "title", "datetime", "itemprop"];
    const attributes = {};
    Array.from(el.attributes).forEach((a) => {
      if (keep.includes(a.name) || a.name.startsWith("data-")) attributes[a.name] = a.value.slice(0, 200);
    });
    const r = el.getBoundingClientRect();
    const fp = { tag: el.tagName.toLowerCase(), attributes, bbox: { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) } };
    const text = controlText(el).slice(0, 200);
    if (text) fp.text = text;
    const label = nearLabel(el);
    if (label) fp.nearLabel = label;
    return fp;
  }

  /** DOM without scripts/styles/overlay, for snapshots and later LLM repair context. */
  function trimmedDom() {
    const clone = document.documentElement.cloneNode(true);
    clone.querySelectorAll(`script, style, noscript, svg, link[rel="stylesheet"], #${HOST_ID}`).forEach((n) => n.remove());
    return "<!doctype html>\n" + clone.outerHTML;
  }

  // ── Recording actions ──────────────────────────────────────────────────────

  const INTERACTIVE = [
    "a[href]", "button", "input", "select", "textarea", "label", "summary", "option", "[onclick]",
    "[role=button]", "[role=link]", "[role=tab]", "[role=menuitem]", "[role=checkbox]", "[role=option]", "[role=switch]",
    "[tabindex]:not([tabindex='-1'])",
  ].join(", ");
  /** A pop-up, in standard markup. A click inside one may not be needed next time (see the compiler). */
  const DIALOG = "dialog, [role=dialog], [role=alertdialog], [aria-modal=true]";

  let mode = "record";
  let lastLabel = null; // { el, at }: the label just clicked, whose control the browser clicks next
  /** Every message to Node goes through the one channel, signed with the token only this closure holds. */
  const send = (kind, payload) => (CHANNEL ? CHANNEL({ token: TOKEN, kind, payload: payload || {} }) : Promise.resolve());

  function clickOffset(client, start, size) {
    const v = Number.isFinite(client) ? client - start : size / 2;
    return Number.isFinite(v) ? Math.max(0, Math.round(v)) : 0;
  }

  function reportAction(step, el) {
    send("action", { step, url: location.href, label: visibleText(el).slice(0, MAX_TEXT), dom: trimmedDom() });
    if (step.type !== "hover") resetHoverTrail();
  }

  // ── Hover menus ────────────────────────────────────────────────────────────
  // Some menus open only while the pointer rests on them, so a replay must hover before it clicks. Mouse moves are not
  // recorded one by one: while the pointer rests, the recorder notes which controls are visible, and the path the
  // pointer took. When a click lands on something that was hidden at an earlier rest, the last element the pointer
  // crossed that was already visible then is what opened it: that hover is recorded just before the click (and, for
  // nested menus, the hover that opened that one too).
  const HOVERABLE = INTERACTIVE + ", li, [aria-haspopup], [aria-expanded]";
  const REST_MS = 120;
  const MAX_RESTS = 30;
  let rests = []; // { visible, seen: Set<Element>, path: Element[] } — path: elements entered since the previous rest
  let path = [];
  let restTimer = 0;

  const isShown = (el) =>
    el.checkVisibility ? el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) : !!(el.offsetWidth || el.offsetHeight);
  function takeRest() {
    const visible = new Set();
    const seen = new Set();
    for (const el of document.querySelectorAll(HOVERABLE)) {
      seen.add(el);
      if (isShown(el)) visible.add(el);
    }
    rests.push({ visible, seen, path });
    path = [];
    if (rests.length > MAX_RESTS) rests.shift();
  }
  let settleAfterAction = false;
  function resetHoverTrail() {
    rests = [];
    path = [];
    clearTimeout(restTimer);
    // What the action itself opened (a date picker, a dropdown) shows up before the pointer moves again: the first
    // move takes a fresh look, so those are not credited to a hover.
    settleAfterAction = true;
    // The page as it is after this action is the starting point for the next one.
    setTimeout(takeRest, 0);
  }
  window.addEventListener(
    "mouseover",
    (e) => {
      if (mode !== "record") return;
      const t = eventTarget(e);
      if (!t) return;
      const el = t.closest(HOVERABLE) || t;
      if (path[path.length - 1] !== el) path.push(el);
    },
    true,
  );
  window.addEventListener(
    "mousemove",
    () => {
      if (mode !== "record") return;
      if (settleAfterAction) {
        settleAfterAction = false;
        takeRest();
      }
      clearTimeout(restTimer);
      restTimer = setTimeout(takeRest, REST_MS);
    },
    true,
  );

  /** The hovers that revealed `el`, outermost first. */
  function openersOf(el) {
    const out = [];
    let target = el;
    let before = rests.length; // only look at rests before the one where `target` showed up
    // Include the path walked since the last rest (the click may come before the pointer rested on the menu).
    const all = [...rests, { visible: null, path }];
    while (target && out.length < 4) {
      let j = -1;
      for (let i = Math.min(before, rests.length) - 1; i >= 0; i--) {
        if (!all[i].visible.has(target)) { j = i; break; }
      }
      if (j < 0) break; // visible all along: no hover needed
      const hidden = all[j].visible;
      // Present but hidden then: a CSS or script menu. Not on the page yet: it may have been added by a timer or a
      // late load, so only a control that says it opens a popup (aria-haspopup / aria-expanded) counts as the opener,
      // or one in the same menu as the target (a header menu that builds its links on hover, as sgx.com's does).
      const existed = all[j].seen.has(target);
      const sameMenu = (c) => {
        const menu = c.closest("nav, header, [role=navigation], [role=menu], [role=menubar]");
        return !!menu && menu.contains(target);
      };
      const popupish = (c) => !!c.closest("[aria-haspopup], [aria-expanded]") || sameMenu(c);
      // The pointer's path after that rest: the last element entered that was already visible then opened the menu.
      // The element it was resting on at that rest counts too: a menu that opens after a short delay (sgx.com) is
      // still closed when the pointer comes to rest on its button.
      const restingOn = all[j].path[all[j].path.length - 1];
      const crossed = [...(restingOn ? [restingOn] : []), ...all.slice(j + 1).flatMap((r) => r.path)];
      const reveal = crossed.indexOf(target) >= 0 ? crossed.slice(0, crossed.indexOf(target)) : crossed;
      let opener = null;
      for (let k = reveal.length - 1; k >= 0; k--) {
        const c = reveal[k];
        if (c.isConnected && c !== target && hidden.has(c) && (existed || popupish(c))) { opener = c; break; }
      }
      if (!opener || out.includes(opener)) break;
      out.unshift(opener);
      target = opener;
      before = j + 1;
    }
    return out;
  }
  setTimeout(takeRest, 0);

  /**
   * The text box Enter was last pressed in. The browser then commits its text and clicks the form's submit button by
   * itself; both events are trusted, but the person only pressed Enter, and replaying them would submit twice.
   */
  let lastEnter = null;
  const followsEnter = () => !!lastEnter && Date.now() - lastEnter.at < 300;

  // On window, and this script runs before the website's: a page cannot swallow an event before the toolbar sees it.
  window.addEventListener(
    "click",
    (e) => {
      // Only what the person did: page scripts also fire clicks and changes (e.g. sgx.com clicks a menu link again,
      // and sets its dropdowns as it loads), and replaying those fails.
      if (!e.isTrusted) return;
      const el = eventTarget(e);
      if (!el) return;
      if (mode !== "record") {
        e.preventDefault();
        e.stopImmediatePropagation();
        onMarkClick(el);
        return;
      }
      if (e.detail === 0 && followsEnter()) return; // no pointer: the browser submitting the form
      if (el.closest("select")) return; // opening a drop-down or choosing in it: the change that follows says it all
      // Report the interactive element the user meant (the link, not the <span> inside it).
      const clickable = el.closest(INTERACTIVE);
      const target = clickable || el;
      // Clicking a <label> makes the browser click its control too: one click for the person, one step for replay.
      const now = Date.now();
      if (lastLabel && now - lastLabel.at < 300 && (lastLabel.el.control === target || lastLabel.el.contains(target))) {
        lastLabel = null;
        return;
      }
      lastLabel = target.tagName === "LABEL" ? { el: target, at: now } : null;
      // A menu that opened on hover: replay the hover(s) first.
      for (const o of openersOf(target)) reportAction({ type: "hover", selectors: selectorsFor(o), fingerprint: fingerprint(o) }, o);
      const r = target.getBoundingClientRect();
      reportAction(
        {
          type: "click",
          selectors: selectorsFor(target),
          fingerprint: fingerprint(target),
          // A click a page script dispatches (new Event("click")) has no position: use the element's centre.
          offsetX: clickOffset(e.clientX, r.left, r.width),
          offsetY: clickOffset(e.clientY, r.top, r.height),
          interactive: !!clickable || getComputedStyle(el).cursor === "pointer",
          // Standard dialog markup only: the Replay treats such a click as a pop-up that may not appear next time.
          ...(target.closest(DIALOG) ? { inDialog: true } : {}),
        },
        target,
      );
    },
    true,
  );
  for (const type of ["mousedown", "mouseup", "pointerdown", "pointerup"]) {
    window.addEventListener(
      type,
      (e) => {
        if (mode !== "record" && eventTarget(e)) {
          e.preventDefault();
          e.stopImmediatePropagation();
        }
      },
      true,
    );
  }
  window.addEventListener(
    "change",
    (e) => {
      if (!e.isTrusted) return;
      const el = eventTarget(e);
      if (!el || mode !== "record" || !("value" in el)) return;
      if (el.type === "checkbox" || el.type === "radio") return; // captured as clicks
      if (followsEnter() && lastEnter.el === el) return; // already reported when Enter was pressed
      reportAction({ type: "change", selectors: selectorsFor(el), fingerprint: fingerprint(el), value: String(el.value) }, el);
    },
    true,
  );
  window.addEventListener(
    "keydown",
    (e) => {
      if (!e.isTrusted) return;
      const el = eventTarget(e);
      if (!el || mode !== "record" || e.key !== "Enter") return;
      if (!el.matches("input, textarea, [contenteditable]")) return;
      lastEnter = { el, at: Date.now() };
      // Commit the field value first so replay types before pressing Enter.
      reportAction({ type: "change", selectors: selectorsFor(el), fingerprint: fingerprint(el), value: String(el.value || "") }, el);
      reportAction({ type: "keyDown", key: "Enter" }, el);
      reportAction({ type: "keyUp", key: "Enter" }, el);
    },
    true,
  );

  // ── Annotation ─────────────────────────────────────────────────────────────

  const listItems = []; // up to 2 marked elements (normalized to list items)
  const fieldEls = new Map(); // markId → element (only while still on this page)
  let state = { marks: { list: null, fields: [], nextPage: null }, dedupeKey: null };

  /** Tag + stable classes: siblings with the same signature are items of the same list. */
  const signature = (el) => tagOf(el) + "|" + Array.from(classesOf(el)).filter(stableToken).sort().join(".");
  /** A table cell stands for its row. */
  const liftCell = (el) => (el.closest && el.closest("td, th") ? el.closest("td, th").parentElement : el);
  const isHeaderRow = (el) => el.tagName === "TR" && !el.querySelector(":scope > td");

  /** Nearest ancestor-or-self that repeats among its siblings (a row, a list item, a card). */
  function repeatedAncestor(el) {
    for (let cur = el; cur && parentOf(cur) && cur !== document.body; cur = parentOf(cur)) {
      const sig = signature(cur);
      const same = Array.from(childrenOf(parentOf(cur))).filter((c) => signature(c) === sig && !isHeaderRow(c));
      if (same.length >= 2 && !isHeaderRow(cur)) return cur;
    }
    return null;
  }
  function siblingItem(item) {
    const ok = (c) => c !== item && signature(c) === signature(item) && !isHeaderRow(c);
    let sib = item.nextElementSibling;
    while (sib && !ok(sib)) sib = sib.nextElementSibling;
    if (sib) return sib;
    sib = item.previousElementSibling;
    while (sib && !ok(sib)) sib = sib.previousElementSibling;
    return sib;
  }

  /** Direct-children tag sequence: "TD,TD,TD". Rows of the same kind have the same one. */
  const childShape = (el) => Array.from(el.children).map((c) => c.tagName).join(",");
  /** Descendant signatures (tag + stable classes, classes only) that an element holds. */
  const descendantSigs = (el) => new Set(Array.from(el.querySelectorAll("*")).filter((d) => d.classList.length).map(signature));

  /**
   * A generalised selector can also match siblings built differently from the two marked entries (sec.gov puts a
   * one-cell company row between its six-cell filing rows). When it does, narrow it with a `:has()` refinement that
   * keeps both marked entries and drops every differently-shaped match; of those, the one keeping the most rows wins.
   * "Shape" is the direct-children layout only: a class the two marked entries happen to share (a "new" badge) must
   * not shrink the list to the rows that carry it. If nothing differs, or nothing separates them, the selector stays.
   */
  function refineToSampleShape(sel, itemA, itemB) {
    const shape = childShape(itemA);
    if (childShape(itemB) !== shape) return sel;
    const sharedSigs = Array.from(descendantSigs(itemA)).filter((s) => descendantSigs(itemB).has(s));
    const sameShape = (el) => childShape(el) === shape;
    let found;
    try {
      found = Array.from(document.querySelectorAll(sel));
    } catch {
      return sel;
    }
    if (found.every(sameShape)) return sel;
    const parts = [];
    const tagCounts = {};
    Array.from(itemA.children).forEach((c) => {
      const t = c.tagName.toLowerCase();
      tagCounts[t] = (tagCounts[t] || 0) + 1;
    });
    Object.entries(tagCounts).forEach(([t, n]) => parts.push(`:has(> ${t}:nth-of-type(${n}))`));
    Array.from(itemA.children).forEach((c) => {
      const classes = Array.from(c.classList).filter(stableToken);
      if (classes.length) parts.push(`:has(> ${c.tagName.toLowerCase()}.${classes.map(cssEscape).join(".")})`);
    });
    sharedSigs.forEach((s) => {
      const [tag, cls] = s.split("|");
      if (cls) parts.push(`:has(${tag.toLowerCase()}.${cls.split(".").map(cssEscape).join(".")})`);
    });
    let best = null;
    let bestCount = 0;
    for (const part of parts) {
      try {
        const next = Array.from(document.querySelectorAll(sel + part));
        if (next.includes(itemA) && next.includes(itemB) && next.every(sameShape) && next.length > bestCount) {
          best = sel + part;
          bestCount = next.length;
        }
      } catch {
        /* invalid selector */
      }
    }
    return best || sel;
  }

  const xpathElements = (expression) => {
    const found = document.evaluate(expression, document, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
    return Array.from({ length: found.snapshotLength }, (_, i) => found.snapshotItem(i));
  };

  /** The table's column headers as XPath's normalize-space() reads them; none when it has no header row. */
  function columnHeaders(table) {
    const headerRow = Array.from(table.rows).find(isHeaderRow);
    if (!headerRow) return [];
    const normalizeSpace = (text) => text.replace(/[ \t\r\n]+/g, " ").replace(/^ | $/g, "");
    const texts = Array.from(headerRow.cells).map((cell) => normalizeSpace(cell.textContent));
    return texts.filter((t) => t && t.length <= MAX_TEXT && !t.includes('"'));
  }

  /**
   * XPath to `table` by its column headers: what the table is about, whatever its ids, classes and place on the page.
   * Among several tables with the same headers, the order decides. Null when it has no header row.
   */
  function tableByHeaders(table) {
    const headers = columnHeaders(table);
    if (!headers.length) return null;
    const hasHeaders = headers.map((text) => `th[normalize-space()="${text}"]`).join(" and ");
    const sameHeaders = `//table[tr[${hasHeaders}] or */tr[${hasHeaders}]]`;
    return `(${sameHeaders})[${xpathElements(sameHeaders).indexOf(table) + 1}]`;
  }

  /** XPath from `table` to the part of it (such as its second <tbody>) that holds the rows. */
  function sectionPath(table, section) {
    if (section === table) return "";
    const sameTag = Array.from(table.children).filter((c) => c.tagName === section.tagName);
    return `/${section.tagName.toLowerCase()}[${sameTag.indexOf(section) + 1}]`;
  }

  /** The selector that finds `rows` by their table's column headers. Null when none finds exactly these. */
  function headerSelector(rows) {
    const table = rows[0].tagName === "TR" && rows[0].closest("table");
    const tablePath = table && tableByHeaders(table);
    if (!tablePath) return null;
    const findsRows = (expression) => {
      const found = xpathElements(expression);
      return found.length === rows.length && found.every((row, i) => row === rows[i]);
    };
    const cellCount = rows[0].querySelectorAll(":scope > td").length;
    const expression = ["tr[td]", `tr[count(td)=${cellCount}]`]
      .map((row) => `${tablePath}${sectionPath(table, rows[0].parentElement)}/${row}`)
      .find(findsRows);
    return expression ? `xpath/${expression}` : null;
  }

  /** What the two marked entries have in common besides their tag, as selectors: their classes, then each data attribute. */
  function sharedMarkup(itemA, itemB) {
    const tag = itemA.tagName.toLowerCase();
    const classes = Array.from(itemA.classList).filter((c) => itemB.classList.contains(c) && stableToken(c));
    const attributes = Array.from(itemA.attributes).map((a) => a.name).filter((n) => n.startsWith("data-") && itemB.hasAttribute(n));
    const byClasses = classes.length ? [`${tag}.${classes.map(cssEscape).join(".")}`] : [];
    return [...byClasses, ...attributes.map((n) => `${tag}[${n}]`)];
  }

  /** Selectors that find the whole List the two entries belong to, and nothing outside it, best first. */
  function listSelectors(itemA, itemB) {
    const list = itemA.parentElement;
    const tag = itemA.tagName.toLowerCase();
    // Never the header row. Not `:has(> td)`: Playwright takes about 75 times longer over it, and a long table then crashes the tab.
    const anyEntry = tag === "tr" ? "tr:has(td)" : tag;
    const shared = sharedMarkup(itemA, itemB);
    const findsList = (selector) => {
      try {
        const found = Array.from(document.querySelectorAll(selector));
        return found.includes(itemA) && found.includes(itemB) && found.every((f) => f.parentElement === list);
      } catch {
        return false; // invalid selector
      }
    };
    const usable = (selectors) => Array.from(new Set(selectors.map((s) => refineToSampleShape(s, itemA, itemB)))).filter(findsList);
    const inContainer = (form) => {
      const container = cssPath(list, document, form);
      return container ? [...shared, anyEntry].map((entry) => `${container} > ${entry}`) : [];
    };

    const best = usable(inContainer(PATH_FORMS[0]));
    const byHeaders = !AGENT_CHOOSES && best.map((s) => headerSelector(Array.from(document.querySelectorAll(s)))).find(Boolean);
    // Nothing looser after the headers: when no table has them, a position could silently give another table's rows.
    return byHeaders ? [...best, byHeaders] : usable([...PATH_FORMS.flatMap(inContainer), ...shared]);
  }

  /**
   * Given two marked elements, find the repeated items (rows, list items, cards) they belong to, and selectors that
   * match all items of that list. Cells are lifted to rows; two marks inside the same item use that item and its next
   * sibling; header rows are excluded.
   */
  function generalize(a0, b0) {
    const a = liftCell(a0);
    const b = liftCell(b0);
    let itemA;
    let itemB;
    let note = "";
    if (a !== b && !a.contains(b) && !b.contains(a)) {
      let lca = a.parentElement;
      while (lca && !lca.contains(b)) lca = lca.parentElement;
      if (!lca) return { error: "Items have no common container." };
      itemA = Array.from(lca.children).find((c) => c.contains(a));
      itemB = Array.from(lca.children).find((c) => c.contains(b));
      if (!itemA || !itemB || signature(itemA) !== signature(itemB)) {
        // Probably two different values of ONE item: use the item they share.
        itemA = repeatedAncestor(lca);
        itemB = null;
      }
    } else {
      itemA = repeatedAncestor(a.contains(b) ? b : a);
    }
    if (itemA && !itemB) {
      itemB = siblingItem(itemA);
      note = "Both clicks were in the same row, so that row and the next one were used. ";
    }
    if (!itemA || !itemB) return { error: "Click the same value (e.g. the date) in two different rows of the list." };
    const selectors = listSelectors(itemA, itemB);
    if (!selectors.length) return { error: "Could not find a selector that matches only the list items." };
    const count = document.querySelectorAll(selectors[0]).length;
    return { itemA, itemB, itemSelectors: selectors.map((s) => [s]), count, note };
  }

  function itemFor(el) {
    const list = state.marks.list;
    if (!list || listItems.length < 2) return null;
    for (const [i, item] of listItems.entries()) if (item.contains(el)) return { item, index: i, other: listItems[1 - i] };
    return null;
  }

  /** A key suggestion for a custom field: table header, <dt>, aria-label, a stable class, then the element kind. */
  function suggestKey(el) {
    const snake = (t) =>
      cleanText(t).toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "_")
        .replace(/^_+|_+$/g, "").replace(/^(\d)/, "n_$1").slice(0, 40).replace(/_+$/, "");
    const pick = () => {
      const cell = el.closest("td, th");
      if (cell && cell.parentElement) {
        const table = cell.closest("table");
        const idx = Array.from(cell.parentElement.children).indexOf(cell);
        const head = table && (table.querySelector("thead tr") || Array.from(table.querySelectorAll("tr")).find(isHeaderRow));
        const h = head && head !== cell.parentElement && head.children[idx];
        if (h && visibleText(h)) return snake(visibleText(h));
      }
      const dd = el.closest("dd");
      if (dd) {
        let dt = dd.previousElementSibling;
        while (dt && dt.tagName !== "DT") dt = dt.previousElementSibling;
        if (dt) return snake(visibleText(dt));
      }
      const named = el.getAttribute("itemprop") || el.getAttribute("aria-label");
      if (named && named.length < 40) return snake(named);
      const cls = Array.from(el.classList).find((c) => stableToken(c) && !/^(js|is|has|govuk|nowrap|active)/.test(c));
      if (cls) return snake(cls);
      const tag = el.tagName.toLowerCase();
      if (tag === "time") return "date";
      if (/^h[1-6]$/.test(tag)) return "title";
      if (tag === "a") return "link";
      if (tag === "img") return "image";
      const label = /^([A-Za-z][A-Za-z ]{1,30}):/.exec(visibleText(el.parentElement || el));
      if (label) return snake(label[1]);
      return tag === "p" ? "text" : "value";
    };
    let key = pick() || "value";
    if (FIELDS.reserved.includes(key)) key += "_value";
    // Another element already saved under this key: number it.
    const taken = new Set(state.marks.fields.map((f) => f.field));
    if (taken.has(key)) for (let i = 2; ; i++) if (!taken.has(`${key}_${i}`)) return `${key}_${i}`;
    return key;
  }

  function fieldMark(el, field, attribute, file) {
    const raw = attribute ? el.getAttribute(attribute) : visibleText(el);
    const inItem = itemFor(el);
    const mark = {
      id: `f${Date.now()}`,
      field,
      attribute: attribute || undefined,
      selectors: selectorsFor(el),
      fingerprint: fingerprint(el),
      rawValue: raw,
      inItem: !!inItem,
      file: file || undefined,
      itemIndex: inItem ? inItem.index : undefined,
      at: Date.now(),
    };
    if (inItem) {
      mark.relativeSelectors = relativeSelectors(el, inItem, attribute);
      if (!mark.relativeSelectors.length && el !== inItem.item) mark.relativeSelectors = [[cssPath(el, inItem.item)]];
      if (el === inItem.item) mark.relativeSelectors = []; // the item element itself
      // Golden value for the other marked item. When nothing is found there, the item has none (null), except in an agent's
      // Recording: its selectors are not chosen yet, so that is only not known.
      const otherEl = inOtherEntry(el, inItem, mark.relativeSelectors);
      if (!otherEl && !AGENT_CHOOSES) mark.otherItemRawValue = null;
      if (otherEl) mark.otherItemRawValue = attribute ? otherEl.getAttribute(attribute) : visibleText(otherEl);
    }
    return mark;
  }

  // ── Overlay UI (shadow DOM so page CSS cannot touch it) ───────────────────

  let ui = null;
  let pending = null; // element awaiting a field form

  function buildOverlay() {
    if (document.getElementById(HOST_ID)) return;
    const host = document.createElement("div");
    host.id = HOST_ID;
    host.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2147483647;";
    // Closed, so page scripts cannot reach the toolbar; only automated tests ask for it open (openToolbarForTests).
    const root = host.attachShadow({ mode: CFG.openToolbar === true ? "open" : "closed" });
    root.innerHTML = `
      <style>
        * { box-sizing: border-box; font: 13px/1.4 system-ui, sans-serif; }
        .panel { position: fixed; right: 16px; bottom: 16px; pointer-events: auto; max-height: calc(100vh - 32px); overflow: auto;
                 background: #111827; color: #f9fafb; border-radius: 10px; padding: 10px; width: 340px; box-shadow: 0 8px 24px rgba(0,0,0,.35); }
        .row { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 6px; }
        button { background: #374151; color: #f9fafb; border: 0; border-radius: 6px; padding: 5px 8px; cursor: pointer; }
        button.active { background: #2563eb; }
        button.primary { background: #16a34a; }
        button.danger { background: #b91c1c; }
        select, input { width: 100%; margin-top: 4px; padding: 4px; border-radius: 4px; border: 0; color: #111; }
        .status { margin-top: 8px; padding: 6px 8px; border-radius: 6px; background: #1f2937; color: #d1d5db; min-height: 1.4em; white-space: pre-line; }
        .status.ok { background: #14532d; color: #dcfce7; }
        .status.warn { background: #713f12; color: #fef3c7; }
        .status.error { background: #7f1d1d; color: #fee2e2; }
        .panel > label { display: block; margin-top: 8px; padding-top: 6px; border-top: 1px solid #374151; }
        .marks { margin-top: 8px; max-height: 220px; overflow: auto; color: #e5e7eb; }
        .mk-sec { display: flex; align-items: baseline; gap: 6px; margin-top: 4px; }
        .mk-sec .mk-n { flex: none; width: 16px; height: 16px; border-radius: 50%; background: #374151; color: #9ca3af;
                        font-size: 11px; line-height: 16px; text-align: center; }
        .mk-sec.done .mk-n { background: #16a34a; color: #fff; }
        .mk-sec .mk-h { font-weight: 600; }
        .mk-sec .mk-v { color: #9ca3af; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .mk-sec.done .mk-v { color: #e5e7eb; }
        table.mk { width: 100%; border-collapse: collapse; margin: 4px 0 2px 22px; width: calc(100% - 22px); table-layout: fixed; }
        table.mk th, table.mk td { font-size: 11px; text-align: left; padding: 2px 4px; border-bottom: 1px solid #374151;
                                   overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        table.mk th { color: #9ca3af; font-weight: 600; }
        table.mk th:first-child, table.mk td:first-child { width: 32%; color: #93c5fd; }
        table.mk td.warn { color: #fca5a5; }
        table.mk td.page { color: #d1d5db; font-style: italic; }
        button:disabled { opacity: .75; cursor: progress; }
        .spin { display: inline-block; width: 11px; height: 11px; margin-right: 6px; vertical-align: -1px; border: 2px solid currentColor;
                border-right-color: transparent; border-radius: 50%; animation: wc-spin .7s linear infinite; }
        @keyframes wc-spin { to { transform: rotate(360deg); } }
        .form { display: none; position: fixed; pointer-events: auto; width: 300px; background: #111827; color: #f9fafb; padding: 10px;
                border: 2px solid #2563eb; border-radius: 10px; box-shadow: 0 8px 24px rgba(0,0,0,.35); }
        .form .f-head { font-weight: 600; margin-bottom: 4px; }
        .form label { display: block; margin-top: 6px; }
        .form label.check { display: flex; gap: 6px; align-items: center; }
        .form label.check input { width: auto; margin: 0; }
        .form .hint { color: #9ca3af; font-weight: 400; font-size: 12px; }
        .form .f-msg { display: none; margin-top: 8px; padding: 6px 8px; border-radius: 6px; background: #fee2e2; color: #7f1d1d; white-space: pre-line; }
        .title { font-weight: 600; display: flex; align-items: center; gap: 6px; cursor: move; user-select: none; touch-action: none; }
        .title .grip { color: #6b7280; letter-spacing: -2px; }
        .title .tb { margin-left: auto; display: flex; gap: 4px; }
        .title .tb button { padding: 1px 7px; font-size: 12px; cursor: pointer; }
        .panel.min { width: auto; }
        .panel.min > :not(.title) { display: none !important; }
        .coach { display: none; position: fixed; pointer-events: auto; background: #fffbeb; color: #1f2937; border: 2px solid #f59e0b;
                 border-radius: 10px; padding: 10px 12px; width: 340px; box-shadow: 0 8px 24px rgba(0,0,0,.25); max-height: 60vh; overflow: auto; }
        .arrow { display: none; position: fixed; pointer-events: none; width: 16px; height: 16px; background: #fffbeb;
                 border: 2px solid #f59e0b; transform: rotate(45deg); }
        .ring { display: none; position: fixed; pointer-events: none; border: 3px solid #f59e0b; border-radius: 6px; animation: wc-pulse 1.4s infinite; }
        @keyframes wc-pulse { 0% { box-shadow: 0 0 0 0 rgba(245,158,11,.7); } 70% { box-shadow: 0 0 0 12px rgba(245,158,11,0); } 100% { box-shadow: 0 0 0 0 rgba(245,158,11,0); } }
        .coach .c-title { font-weight: 700; }
        .coach .c-progress { color: #92400e; font-size: 12px; }
        .coach .c-text { margin-top: 6px; white-space: pre-line; }
        .coach .c-feedback { display: none; margin-top: 8px; padding: 6px 8px; border-radius: 6px; white-space: pre-line; }
        .coach .c-feedback.ok { display: block; background: #dcfce7; color: #14532d; }
        .coach .c-feedback.error { display: block; background: #fee2e2; color: #7f1d1d; }
        .coach .c-feedback.info { display: block; background: #e0f2fe; color: #0c4a6e; }
        .coach .c-feedback.busy { display: block; background: #e0f2fe; color: #0c4a6e; }
        .coach .c-feedback.busy::before { content: ""; display: inline-block; width: 11px; height: 11px; margin-right: 6px; vertical-align: -1px;
                                          border: 2px solid currentColor; border-right-color: transparent; border-radius: 50%; animation: wc-spin .7s linear infinite; }
        .coach table { margin-top: 8px; border-collapse: collapse; width: 100%; }
        .coach th, .coach td { font-size: 11px; text-align: left; border-bottom: 1px solid #fde68a; padding: 2px 4px;
                               max-width: 110px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .coach ul { margin: 6px 0 0; padding-left: 18px; }
        .coach button { background: #92400e; }
        .coach button.primary { background: #16a34a; }
        .ol { position: fixed; pointer-events: none; border: 1px dashed #f59e0b; }
        .ol.marked { border: 2px solid #f59e0b; }
        .ol span { position: absolute; left: -2px; top: -18px; background: #f59e0b; color: #111; font: 600 11px/16px system-ui, sans-serif; padding: 0 5px; border-radius: 3px; }
      </style>
      <div id="outlines"></div>
      <div class="panel" part="panel">
        <div class="title" id="drag" title="Drag to move the toolbar"><span class="grip">⋮⋮</span>● Recording
          <span class="tb"><button id="corner" title="Move to the next corner">⇆</button><button id="collapse" title="Hide the buttons">–</button></span></div>
        <div class="row">
          <button data-mode="record" class="active">Record</button>
          <button data-mode="list">Mark list items</button>
          <button data-mode="field">Mark field</button>
          <button data-mode="next">Mark next page</button>
        </div>
        <div class="marks" id="marks"></div>
        <label>Dedupe key<select id="dedupe"></select></label>
        <div class="row"><button id="finish" class="primary">Finish recording</button><button id="stop-rec" class="danger" title="Stop now and close this window">Stop recording</button></div>
        <div class="status" id="status">Click through the site. Then mark the list, fields and next page.</div>
      </div>
      <div id="highlight" style="position:fixed;pointer-events:none;border:2px solid #2563eb;background:rgba(37,99,235,.12);display:none;"></div>
      <div class="ring" id="ring"></div>
      <div class="form" id="field-form">
        <div class="f-head">Save this as a field</div>
        <div id="field-el"></div>
        <button id="parent" title="Select the parent element">Parent ↑</button>
        ${SCHEMA === "filings"
          ? `<label>Field<select id="field-name">${FIELDS.filingsFields.map((f) => `<option value="${escapeHtml(f)}">${escapeHtml(f)}</option>`).join("")}<option value="__extra">extra_info…</option></select></label>
        <input id="extra-name" placeholder="extra_info key (snake_case)" style="display:none">`
          : `<label>Key <span class="hint">your name for this value</span><input id="field-key" list="key-list" autocomplete="off" spellcheck="false"></label>
        <datalist id="key-list"></datalist>`}
        <label>Value from<select id="field-attr"></select></label>
        ${SCHEMA === "custom" ? `<label class="check" id="file-row"><input type="checkbox" id="field-file"> Download this link as a file</label>` : ""}
        <div class="row"><button id="save-field" class="primary">Save field</button><button id="cancel-field">Cancel</button></div>
        <div class="f-msg" id="field-msg"></div>
      </div>
      <div class="arrow" id="coach-arrow"></div>
      <div class="coach" id="coach">
        <div class="c-title" id="coach-title"></div>
        <div class="c-progress" id="coach-progress"></div>
        <div class="c-text" id="coach-text"></div>
        <div class="c-feedback" id="coach-feedback"></div>
        <div id="coach-extra"></div>
        <div class="row" id="coach-buttons"></div>
      </div>`;
    (document.body || document.documentElement).appendChild(host);
    ui = root;

    root.querySelectorAll("[data-mode]").forEach((b) => b.addEventListener("click", () => setMode(b.dataset.mode)));
    if (SCHEMA === "filings") {
      root.getElementById("field-name").addEventListener("change", (e) => {
        root.getElementById("extra-name").style.display = e.target.value === "__extra" ? "block" : "none";
      });
    } else {
      root.getElementById("field-attr").addEventListener("change", showFileRow);
      root.getElementById("field-key").addEventListener("keydown", (e) => {
        if (e.key === "Enter") saveField();
      });
    }
    root.getElementById("parent").addEventListener("click", () => {
      if (pending && pending.parentElement && pending.parentElement !== document.body) openFieldForm(pending.parentElement);
    });
    root.getElementById("cancel-field").addEventListener("click", closeFieldForm);
    root.getElementById("save-field").addEventListener("click", saveField);
    root.getElementById("dedupe").addEventListener("change", async (e) => {
      const value = e.target.value;
      if (await commit("dedupeKey", value, { explicit: true })) {
        state.dedupeKey = value;
        state.dedupeExplicit = true;
      } else renderMarks();
    });
    root.getElementById("finish").addEventListener("click", finish);
    // Stop asks for a second click (browser confirm dialogs are dismissed in automated browsers).
    let stopArmed = 0;
    root.getElementById("stop-rec").addEventListener("click", (e) => {
      const b = e.currentTarget;
      if (Date.now() - stopArmed > 3000) {
        stopArmed = Date.now();
        b.textContent = "Click again to stop";
        setTimeout(() => {
          if (Date.now() - stopArmed >= 3000) b.textContent = stopLabel();
        }, 3100);
        return;
      }
      b.disabled = true;
      b.textContent = "Stopping…";
      send("stop");
    });
    setupPanelMoving(root);
    root.getElementById("coach-buttons").addEventListener("click", (e) => {
      const b = e.target.closest && e.target.closest("[data-coach]");
      if (b) send("coach", { button: b.dataset.coach });
    });
    document.addEventListener("mousemove", (e) => {
      if (mode === "record") return;
      const el = eventTarget(e);
      if (el) highlight(el);
    }, true);
    window.addEventListener("scroll", () => { drawOutlines(); scheduleLayout(); }, true);
    window.addEventListener("resize", () => { drawOutlines(); scheduleLayout(); });
    // Lists rendered by scripts change under us.
    setInterval(() => { drawOutlines(); scheduleLayout(); }, 500);
    renderMarks();
    renderCoach(state.coach || null);
  }

  /** Sends a mark to Node, which may refuse it (tutorial, or an agent's mark that fails its checks). Returns the refusal. */
  async function commit(kind, value, extra) {
    let r;
    try {
      r = await send("mark", Object.assign({ kind, value }, extra || {}));
    } catch {
      r = undefined;
    }
    if (r && r.rejected) {
      setStatus(r.rejected, "error");
      return r.rejected;
    }
    return undefined;
  }

  /** Toolbar status line. tone: info (default), ok, warn, error. */
  function setStatus(text, tone) {
    if (!ui) return;
    const st = ui.getElementById("status");
    st.textContent = text;
    st.className = `status${tone && tone !== "info" ? ` ${tone}` : ""}`;
    // While the field form is open, show messages next to it too (in the tutorial the coach panel shows them).
    const msg = ui.getElementById("field-msg");
    const show = !!pending && !!text && !state.coach && !/^Saved /.test(text);
    msg.style.display = show ? "block" : "none";
    msg.textContent = show ? text : "";
    scheduleLayout();
  }
  function highlight(el) {
    const h = ui && ui.getElementById("highlight");
    if (!h) return;
    if (!el) {
      h.style.display = "none";
      return;
    }
    const r = el.getBoundingClientRect();
    Object.assign(h.style, { display: "block", left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
  }

  /** Dashed box around every entry the marked list matches; the two marked entries are numbered 1 and 2. */
  function drawOutlines() {
    const box = ui && ui.getElementById("outlines");
    if (!box) return;
    const list = state.marks.list;
    let els = [];
    if (list) {
      try {
        els = Array.from(document.querySelectorAll(list.itemSelectors[0][0])).slice(0, 300);
      } catch {
        els = [];
      }
    }
    box.innerHTML = els
      .map((el) => {
        const r = el.getBoundingClientRect();
        if (!r.width || r.bottom < 0 || r.top > window.innerHeight) return "";
        const n = listItems.indexOf(el);
        return `<div class="ol${n >= 0 ? " marked" : ""}" style="left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px">${n >= 0 ? `<span>${n + 1}</span>` : ""}</div>`;
      })
      .join("");
  }

  /** Coach panel (guided tutorial). Node keeps the current view and serves it with the "state" message. */
  function renderCoach(view) {
    if (!ui) return;
    state.coach = view;
    const stopBtn = ui.getElementById("stop-rec");
    if (!stopBtn.disabled) stopBtn.textContent = stopLabel();
    const c = ui.getElementById("coach");
    if (!view) {
      c.style.display = "none";
      return;
    }
    c.style.display = "block";
    ui.getElementById("coach-title").textContent = view.title || "";
    ui.getElementById("coach-progress").textContent = view.progress || "";
    ui.getElementById("coach-text").textContent = view.text || "";
    const fb = ui.getElementById("coach-feedback");
    fb.className = `c-feedback${view.feedback ? ` ${view.feedback.tone}` : ""}`;
    fb.textContent = view.feedback ? view.feedback.text : "";
    let extra = "";
    if (view.table) {
      extra += `<table><tr>${view.table.columns.map((h) => `<th>${escapeHtml(h)}</th>`).join("")}</tr>${view.table.rows
        .map((r) => `<tr>${r.map((v) => `<td title="${escapeHtml(v)}">${escapeHtml(v)}</td>`).join("")}</tr>`)
        .join("")}</table>`;
    }
    if (view.bullets && view.bullets.length) extra += `<ul>${view.bullets.map((b) => `<li>${escapeHtml(b)}</li>`).join("")}</ul>`;
    ui.getElementById("coach-extra").innerHTML = extra;
    ui.getElementById("coach-buttons").innerHTML = (view.buttons || [])
      .map((b) => `<button data-coach="${escapeHtml(b.id)}"${b.primary ? ' class="primary"' : ""}>${escapeHtml(b.label)}</button>`)
      .join("");
    viewSeq += 1;
    layout();
  }

  // ── Placement: field form beside the clicked element, coach beside what to click next ─────

  const EDGE = 8;
  const GAP = 14;
  let viewSeq = 0;
  let scrolledFor = "";
  let layoutQueued = false;

  function scheduleLayout() {
    if (layoutQueued) return;
    layoutQueued = true;
    requestAnimationFrame(() => {
      layoutQueued = false;
      layout();
    });
  }

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(v, hi));
  const fits = (r) => r.left >= EDGE && r.top >= EDGE && r.left + r.w <= innerWidth - EDGE && r.top + r.h <= innerHeight - EDGE;
  const overlaps = (r, o) => r.left < o.right && r.left + r.w > o.left && r.top < o.bottom && r.top + r.h > o.top;
  const inView = (r) => r.width > 0 && r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth;

  /** A w×h box beside rect `a`: the first side in `order` that fits on screen and covers nothing in `avoid`. */
  function placeNear(w, h, a, avoid, order) {
    const midY = clamp(a.top + a.height / 2 - h / 2, EDGE, innerHeight - EDGE - h);
    const midX = clamp(a.left + a.width / 2 - w / 2, EDGE, innerWidth - EDGE - w);
    const at = {
      right: { left: a.right + GAP, top: midY },
      left: { left: a.left - GAP - w, top: midY },
      below: { left: midX, top: a.bottom + GAP },
      above: { left: midX, top: a.top - GAP - h },
    };
    const options = order.map((side) => Object.assign({ side, w, h }, at[side]));
    return (
      options.find((r) => fits(r) && !avoid.some((o) => overlaps(r, o))) ||
      options.find((r) => fits(r) && !overlaps(r, a)) || { side: null, w, h, left: midX, top: clamp(a.bottom + GAP, EDGE, innerHeight - EDGE - h) }
    );
  }

  /** The element the coach points at now, from view.point and the toolbar mode. */
  function coachTarget() {
    const p = (state.coach && state.coach.point) || {};
    if (p.ui) {
      const el = ui.getElementById(p.ui);
      return el ? { el, inToolbar: true } : null;
    }
    if (p.mode && mode !== p.mode) return { el: ui.querySelector(`[data-mode="${p.mode}"]`), inToolbar: true };
    const targets = p.targets || [];
    if (!targets.length) return null;
    const i = mode === "list" ? Math.min(listItems.length, targets.length - 1) : 0;
    let el;
    try {
      el = document.querySelector(targets[i]);
    } catch {
      el = null;
    }
    if (!el || !el.getBoundingClientRect().width) return null;
    const key = `${viewSeq}|${targets[i]}`;
    if (scrolledFor !== key) {
      scrolledFor = key;
      if (!inView(el.getBoundingClientRect())) el.scrollIntoView({ block: "center", inline: "nearest" });
    }
    const others = targets.filter((_, j) => j !== i).map((sel) => {
      try {
        const o = document.querySelector(sel);
        return o ? o.getBoundingClientRect() : null;
      } catch {
        return null;
      }
    });
    return { el, inToolbar: false, avoid: others.filter(Boolean) };
  }

  // ── Moving the toolbar off whatever it covers ────────────────────────────
  // Drag it by the title, send it to the next corner, or collapse it to the title. Kept per site for this tab.
  const PANEL_KEY = "__wcPanel";
  function loadPanel() {
    try { return JSON.parse(sessionStorage.getItem(PANEL_KEY) || "null") || {}; } catch { return {}; }
  }
  function savePanel(v) {
    try { sessionStorage.setItem(PANEL_KEY, JSON.stringify(v)); } catch { /* storage blocked */ }
  }
  function placePanel(panel, x, y) {
    const r = panel.getBoundingClientRect();
    const left = Math.min(Math.max(0, x), Math.max(0, innerWidth - r.width));
    const top = Math.min(Math.max(0, y), Math.max(0, innerHeight - Math.min(r.height, 40)));
    Object.assign(panel.style, { left: `${left}px`, top: `${top}px`, right: "auto", bottom: "auto" });
    return { x: left, y: top };
  }
  function setupPanelMoving(root) {
    const panel = root.querySelector(".panel");
    const saved = loadPanel();
    const collapse = root.getElementById("collapse");
    const setMin = (min) => {
      panel.classList.toggle("min", min);
      collapse.textContent = min ? "+" : "–";
      collapse.title = min ? "Show the buttons" : "Hide the buttons";
    };
    setMin(!!saved.min);
    if (typeof saved.x === "number") placePanel(panel, saved.x, saved.y);
    const store = (pos) => savePanel({ ...loadPanel(), ...pos });

    collapse.addEventListener("click", (e) => {
      e.stopPropagation();
      const min = !panel.classList.contains("min");
      setMin(min);
      store({ min });
      scheduleLayout();
    });
    let corner = 0;
    root.getElementById("corner").addEventListener("click", (e) => {
      e.stopPropagation();
      const r = panel.getBoundingClientRect();
      corner = (corner + 1) % 4; // bottom-left, top-left, top-right, bottom-right
      const corners = [[16, innerHeight - r.height - 16], [16, 16], [innerWidth - r.width - 16, 16], [innerWidth - r.width - 16, innerHeight - r.height - 16]];
      store(placePanel(panel, corners[corner][0], corners[corner][1]));
      scheduleLayout();
    });

    const drag = root.getElementById("drag");
    let start = null;
    drag.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || (e.target.closest && e.target.closest("button"))) return;
      const r = panel.getBoundingClientRect();
      start = { dx: e.clientX - r.left, dy: e.clientY - r.top };
      drag.setPointerCapture(e.pointerId);
      e.preventDefault();
    });
    drag.addEventListener("pointermove", (e) => {
      if (!start) return;
      placePanel(panel, e.clientX - start.dx, e.clientY - start.dy);
      scheduleLayout();
    });
    const end = (e) => {
      if (!start) return;
      start = null;
      drag.releasePointerCapture(e.pointerId);
      const r = panel.getBoundingClientRect();
      store({ x: r.left, y: r.top });
    };
    drag.addEventListener("pointerup", end);
    drag.addEventListener("pointercancel", end);
    // Keep it on screen when the window shrinks.
    window.addEventListener("resize", () => {
      const p = loadPanel();
      if (typeof p.x === "number") placePanel(panel, p.x, p.y);
    });
  }

  function layout() {
    if (!ui) return;
    const form = ui.getElementById("field-form");
    const toolbar = ui.querySelector(".panel").getBoundingClientRect();
    let formRect = null;
    let pendingRect = null;
    if (pending && form.style.display === "block") {
      pendingRect = pending.getBoundingClientRect();
      const p = placeNear(form.offsetWidth, form.offsetHeight, pendingRect, [pendingRect, toolbar], ["below", "above", "right", "left"]);
      form.style.left = `${p.left}px`;
      form.style.top = `${p.top}px`;
      formRect = form.getBoundingClientRect();
    }
    layoutCoach(toolbar, formRect, pendingRect);
  }

  function layoutCoach(toolbar, formRect, pendingRect) {
    const c = ui.getElementById("coach");
    const ring = ui.getElementById("ring");
    const arrow = ui.getElementById("coach-arrow");
    const view = state.coach;
    ring.style.display = "none";
    arrow.style.display = "none";
    if (!view) return;
    const w = c.offsetWidth;
    const h = c.offsetHeight;
    const t = formRect ? null : coachTarget();
    let p;
    let anchor = null;
    if (formRect) {
      anchor = formRect;
      p = placeNear(w, h, formRect, [formRect, toolbar].concat(pendingRect ? [pendingRect] : []), ["right", "left", "above", "below"]);
    } else if (t) {
      const r = t.el.getBoundingClientRect();
      Object.assign(ring.style, { display: "block", left: `${r.left - 5}px`, top: `${r.top - 5}px`, width: `${r.width + 10}px`, height: `${r.height + 10}px` });
      if (t.inToolbar) {
        // Beside the toolbar, pointing at it; the ring shows which button.
        anchor = r;
        p = placeNear(w, h, toolbar, [toolbar], ["left", "above"]);
        if (p.side === "left") p.top = clamp(r.top + r.height / 2 - h / 2, EDGE, innerHeight - EDGE - h);
      } else {
        anchor = r;
        p = placeNear(w, h, r, [r, toolbar].concat(t.avoid), ["right", "left", "below", "above"]);
      }
    } else if (view.point && view.point.center) {
      p = { side: null, left: (innerWidth - w) / 2, top: Math.max(EDGE, innerHeight * 0.1) };
    } else {
      p = { side: null, left: innerWidth - 16 - w, top: Math.max(EDGE, toolbar.top - 10 - h) };
    }
    c.style.left = `${Math.round(p.left)}px`;
    c.style.top = `${Math.round(p.top)}px`;
    if (anchor && p.side) {
      // A diamond under the panel's edge, on the side facing what it points at.
      const ay = clamp(anchor.top + anchor.height / 2, p.top + 14, p.top + h - 14);
      const ax = clamp(anchor.left + anchor.width / 2, p.left + 14, p.left + w - 14);
      const pos = {
        right: [p.left - 8, ay - 8],
        left: [p.left + w - 8, ay - 8],
        below: [ax - 8, p.top - 8],
        above: [ax - 8, p.top + h - 8],
      }[p.side];
      Object.assign(arrow.style, { display: "block", left: `${pos[0]}px`, top: `${pos[1]}px` });
    }
  }
  const stopLabel = () => (state.coach ? "Stop tutorial" : "Stop recording");

  function setMode(m) {
    mode = m;
    ui.querySelectorAll("[data-mode]").forEach((b) => b.classList.toggle("active", b.dataset.mode === m));
    highlight(null);
    closeFieldForm();
    scheduleLayout();
    const help = {
      record: "Recording clicks and inputs.",
      list: "Click the same value (e.g. the date) in two different rows of the list.",
      field: "Click a value inside row 1 or row 2 of the marked list (or anywhere on the page).",
      next: "Click the “Next” control (not a page number).",
    };
    setStatus(help[m]);
  }

  // The three marks. Each saves one the same way for a person's clicks and for an agent (agentMark), and says why when
  // it cannot: { error }. An error the toolbar already shows (Node refused the mark) comes back with `shown`.

  /** Marks the List that holds both elements. */
  async function markList(a, b) {
    listItems.length = 0;
    const g = generalize(a, b);
    if (g.error) return { error: g.error };
    listItems.push(g.itemA, g.itemB);
    const list = {
      itemSelectors: g.itemSelectors,
      count: g.count,
      items: [g.itemA, g.itemB].map((it) => ({ selectors: selectorsFor(it), fingerprint: fingerprint(it) })),
      pageUrl: location.href,
      at: Date.now(),
    };
    const refusal = await commit("list", list, { meta: { sameItem: !!g.note } });
    if (refusal) {
      listItems.length = 0;
      return { error: refusal, shown: true };
    }
    state.marks.list = list;
    renderMarks();
    drawOutlines();
    return { note: g.note, count: g.count, item: g.itemA };
  }

  /** Where a control leads, as an address: a link's target, or the form a button sends. Null when only a script knows. */
  function leadsTo(target) {
    const link = target.closest("a[href]");
    const submits = target.matches("button, input") && ["submit", "image"].includes(target.type) && target.form;
    if (!link && !submits) return null;
    // A page can name an element "getAttribute" or "baseURI", which then stands in for the form's or the document's own.
    const formAction = () => target.getAttribute("formaction") || attributeOf(target.form, "action") || location.href;
    try {
      const url = new URL(link ? link.getAttribute("href") : formAction(), target.baseURI);
      return /^https?:$/.test(url.protocol) ? url.href : null;
    } catch {
      return null;
    }
  }

  async function markNextPage(el) {
    const target = el.closest(INTERACTIVE) || el;
    const text = controlText(target);
    if (/^\d+$/.test(text)) return { error: `“${text}” is a page number. Click the “Next” control instead (the arrow or “Next page” link).` };
    const next = { selectors: selectorsFor(target), fingerprint: fingerprint(target), text: text.slice(0, MAX_TEXT), at: Date.now() };
    const address = leadsTo(target);
    if (address) next.leadsTo = address;
    const refusal = await commit("nextPage", next);
    if (refusal) return { error: refusal, shown: true };
    state.marks.nextPage = next;
    renderMarks();
    return {};
  }

  async function onMarkClick(el) {
    if (mode === "list") {
      if (listItems.length >= 2) listItems.length = 0; // re-marking the list
      listItems.push(el);
      scheduleLayout();
      if (listItems.length < 2) {
        setStatus("Now click the same value in another row.");
        return;
      }
      const marked = await markList(listItems[0], listItems[1]);
      if (marked.error) {
        if (marked.shown) highlight(null);
        else setStatus(marked.error, "error");
        scheduleLayout();
        return;
      }
      setMode("field");
      setStatus(`${marked.note}List marked: ${marked.count} entries found (dashed boxes). Now mark fields inside row 1 or row 2.`, "ok");
      highlight(marked.item);
    } else if (mode === "field") {
      openFieldForm(el);
    } else if (mode === "next") {
      const marked = await markNextPage(el);
      if (marked.error) {
        if (!marked.shown) setStatus(marked.error, "error");
        return;
      }
      setMode("record");
      setStatus("Next-page control marked.", "ok");
    }
  }

  /** What is read from an element unless someone chooses: a link's address, a <time>'s date, else the text (""). */
  const defaultAttribute = (el) => ["href", "datetime"].find((name) => el.hasAttribute(name)) || "";

  function openFieldForm(el) {
    pending = el;
    highlight(el);
    const form = ui.getElementById("field-form");
    form.style.display = "block";
    const text = visibleText(el);
    ui.getElementById("field-el").textContent = `<${el.tagName.toLowerCase()}> ${text ? `“${text.slice(0, 50)}”` : ""}`;
    const attrSel = ui.getElementById("field-attr");
    const options = [`<option value="">text</option>`].concat(
      Array.from(el.attributes)
        .filter((a) => a.name !== "class" && a.name !== "style")
        .map((a) => `<option value="${escapeHtml(a.name)}">${escapeHtml(a.name)} = ${escapeHtml(a.value.slice(0, 30))}</option>`),
    );
    attrSel.innerHTML = options.join("");
    attrSel.value = defaultAttribute(el);
    if (SCHEMA === "custom") {
      const keyInput = ui.getElementById("field-key");
      ui.getElementById("key-list").innerHTML = state.marks.fields.map((f) => `<option value="${escapeHtml(f.field)}">`).join("");
      keyInput.value = suggestKey(el);
      ui.getElementById("field-file").checked = false;
      showFileRow();
      setTimeout(() => {
        keyInput.focus();
        keyInput.select();
      }, 0);
    }
    setStatus("");
    layout();
  }

  function closeFieldForm() {
    pending = null;
    if (ui) {
      ui.getElementById("field-form").style.display = "none";
      ui.getElementById("field-msg").style.display = "none";
    }
    if (mode !== "record") highlight(null);
    scheduleLayout();
  }

  const short = (v) => `“${String(v).slice(0, 40)}”`;
  /** Values of a field mark for row 1 and row 2 (the two marked entries, in marking order). */
  const rowValues = (f) => (f.itemIndex === 1 ? [f.otherItemRawValue, f.rawValue] : [f.rawValue, f.otherItemRawValue]);

  /** "Download this link as a file" only makes sense for a link address. */
  function showFileRow() {
    const a = ui.getElementById("field-attr").value;
    const row = ui.getElementById("file-row");
    const link = a === "href" || a === "src";
    row.style.display = link ? "flex" : "none";
    if (!link) ui.getElementById("field-file").checked = false;
  }

  function customKeyProblem(field) {
    if (!CUSTOM_KEY.test(field)) return "Give this value a key: letters, digits and _, starting with a letter (e.g. headline).";
    if (FIELDS.reserved.includes(field)) return `“${field}” is added to every Item by the crawler. Choose another key.`;
    return "";
  }

  /** Saves a Field mark; returns { mark }, or { error } when Node refused it. */
  async function markField(el, { field, attribute, file }) {
    const mark = fieldMark(el, field, attribute, file);
    const refusal = await commit("field", mark);
    if (refusal) return { error: refusal, shown: true };
    fieldEls.set(mark.id, el);
    state.marks.fields = state.marks.fields.filter((f) => f.field !== field).concat(mark);
    renderMarks();
    return { mark };
  }

  /** Says what was saved, with the values it found, so a wrong mark is noticed at once. */
  function reportField(mark) {
    const { field } = mark;
    if (mark.inItem) {
      const [r1, r2] = rowValues(mark);
      if (mark.otherItemRawValue == null) {
        const other = (mark.itemIndex ?? 0) === 0 ? 2 : 1;
        setStatus(`⚠ Saved ${field} = ${short(mark.rawValue)}, but nothing matching was found in row ${other}. ` +
          "This rule may not work for the other rows: try “Parent ↑” or click a different element.", "warn");
      } else setStatus(`Saved ${field}. Row 1: ${short(r1)} · Row 2: ${short(r2)}`, "ok");
    } else if (state.marks.list) {
      setStatus(`Saved ${field} = ${short(mark.rawValue)} as a page value (outside the marked rows): every ${SCHEMA === "filings" ? "filing" : "Item"} gets this same value.`, "ok");
    } else setStatus(`Saved ${field} = ${short(mark.rawValue)}.`, "ok");
  }

  async function saveField() {
    if (!pending) return;
    let field;
    let file = false;
    if (SCHEMA === "custom") {
      field = ui.getElementById("field-key").value.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
      const problem = customKeyProblem(field);
      if (problem) {
        setStatus(problem, "error");
        return;
      }
      file = ui.getElementById("field-file").checked;
    } else field = ui.getElementById("field-name").value;
    if (field === "__extra") {
      const key = ui.getElementById("extra-name").value.trim();
      if (!CUSTOM_KEY.test(key)) {
        setStatus("extra_info key must be a short snake_case name, e.g. category.", "error");
        return;
      }
      field = `${FIELDS.extraInfoPrefix}${key}`;
    }
    let attribute = ui.getElementById("field-attr").value || undefined;
    let el = pending;
    if (SCHEMA === "filings" && /(^|_)url$/.test(field) && attribute !== "href") {
      // A URL is the link's address, not its text: use the link itself (the clicked one, or the only one inside).
      const links = el.matches("a[href]") ? [el] : el.closest("a[href]") ? [el.closest("a[href]")] : Array.from(el.querySelectorAll("a[href]"));
      if (links.length !== 1) {
        setStatus(links.length ? "There are several links here: click the document link itself." : "No link here: click the document link itself.", "error");
        return;
      }
      el = links[0];
      attribute = "href";
    }
    const saved = await markField(el, { field, attribute, file });
    if (saved.error) return;
    closeFieldForm();
    reportField(saved.mark);
  }

  // ── Called by Node, never by the website (it cannot see this world) ───────

  /** Why a person looking at the page could not see this element, or "" when they could. */
  function whyNotVisible(el) {
    if (!isShown(el)) return "it is hidden";
    el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
    const boxes = Array.from(el.getClientRects()).filter((r) => r.width >= 1 && r.height >= 1);
    if (!boxes.length) return "it has no size on the page";
    const inView = boxes.filter((r) => r.right > 0 && r.bottom > 0 && r.left < window.innerWidth && r.top < window.innerHeight);
    if (!inView.length) return "it is outside the part of the page that can be seen";
    const onTop = (x, y) => {
      const top = document.elementsFromPoint(x, y).find((n) => !isOverlay(n));
      return !!top && (top === el || el.contains(top) || (top.contains(el) && getComputedStyle(el).pointerEvents === "none"));
    };
    // The middle, then nearer each end: the middle of a wide row may be the gap between two values.
    const isUncovered = inView.some((r) => [0.5, 0.1, 0.9].some((part) => onTop(r.left + r.width * part, r.top + r.height / 2)));
    return isUncovered ? "" : "something else on the page covers it";
  }

  /** The one element a selector matches, or why there is none to use. */
  function findOnly(selector) {
    let found;
    try {
      found = document.querySelectorAll(selector);
    } catch {
      return { error: `“${selector}” is not a valid CSS selector` };
    }
    if (found.length !== 1) return { error: `“${selector}” matches ${found.length} elements on the page, not one` };
    return isOverlay(found[0]) ? { error: "the recorder's own toolbar cannot be marked" } : { el: found[0] };
  }

  /** What is on the page now, for Node to check a mark against: { problem } or { value, leadsTo }. */
  function inspect({ selector, attribute }) {
    const { el, error } = findOnly(selector);
    if (error) return { problem: error };
    const hidden = whyNotVisible(el);
    if (hidden) return { problem: `“${selector}” cannot be marked: ${hidden}` };
    return { value: attribute ? el.getAttribute(attribute) : visibleText(el), leadsTo: leadsTo(el.closest(INTERACTIVE) || el) };
  }

  function agentFieldProblem(el, { field, attribute }) {
    if (attribute && !el.hasAttribute(attribute)) return `the element has no “${attribute}” attribute`;
    if (SCHEMA === "custom") return customKeyProblem(field);
    const isFilingsField = FIELDS.filingsFields.includes(field) ||
      (field.startsWith(FIELDS.extraInfoPrefix) && CUSTOM_KEY.test(field.slice(FIELDS.extraInfoPrefix.length)));
    return isFilingsField ? "" : `“${field}” is not a filings Field`;
  }

  /** Makes a mark for an agent, with the same code as a person's clicks. Node checks it before keeping it. */
  async function agentMark(request) {
    if (!ui) return { error: "the page is still loading" };
    const els = [];
    for (const selector of request.targets) {
      const { el, error } = findOnly(selector);
      if (error) return { error };
      els.push(el);
    }
    setMode("record"); // closes a half-made mark of the person's
    if (request.kind === "list") {
      const marked = await markList(els[0], els[1]);
      if (!marked.error) {
        setStatus(`List marked: ${marked.count} entries found (dashed boxes).`, "ok");
        highlight(marked.item);
      }
      return marked.error ? { error: marked.error } : {};
    }
    if (request.kind === "nextPage") {
      const marked = await markNextPage(els[0]);
      if (!marked.error) {
        setStatus("Next-page control marked.", "ok");
        highlight(els[0]);
      }
      return marked;
    }
    const attribute = request.attribute ?? defaultAttribute(els[0]);
    const problem = agentFieldProblem(els[0], { field: request.field, attribute });
    if (problem) return { error: problem };
    const saved = await markField(els[0], { field: request.field, attribute, file: request.file });
    if (saved.error) return { error: saved.error };
    reportField(saved.mark);
    highlight(els[0]);
    return {};
  }

  window.__wcToolbar = {
    agentMark,
    inspect,
    viewport: () => ({ width: window.innerWidth, height: window.innerHeight }),
    /** The coach view changed: fetch it over the channel. */
    refreshCoach: async () => {
      const s = await send("state");
      if (s) renderCoach(s.coach || null);
    },
  };

  function renderMarks() {
    if (!ui) return;
    const m = state.marks;
    const sec = (n, done, head, value, title) =>
      `<div class="mk-sec${done ? " done" : ""}"${title ? ` title="${escapeHtml(title)}"` : ""}><span class="mk-n">${done ? "✓" : n}</span>` +
      `<span class="mk-h">${head}</span><span class="mk-v">${escapeHtml(value)}</span></div>`;
    let html = sec(1, !!m.list, "List", m.list ? `${m.list.count} entries per page` : "not marked yet", m.list ? m.list.itemSelectors[0][0] : "");
    html += sec(2, m.fields.length > 0, SCHEMA === "filings" ? "Fields" : "Values", m.fields.length ? `${m.fields.length} saved` : "none yet");
    if (m.fields.length) {
      const cell = (v, cls) => `<td${cls ? ` class="${cls}"` : ""} title="${escapeHtml(v)}">${escapeHtml(v)}</td>`;
      const rows = m.fields.map((f) => {
        const name = f.file ? `${f.field} ⤓` : f.field;
        if (!f.inItem) return `<tr>${cell(name)}<td colspan="2" class="page" title="${escapeHtml(f.rawValue)}">${escapeHtml(f.rawValue)} (same for all)</td></tr>`;
        const [r1, r2] = rowValues(f);
        return `<tr>${cell(name)}${r1 == null ? cell("⚠ not found", "warn") : cell(r1)}${r2 == null ? cell("⚠ not found", "warn") : cell(r2)}</tr>`;
      });
      html += `<table class="mk"><tr><th>${SCHEMA === "filings" ? "Field" : "Key"}</th><th>Row 1</th><th>Row 2</th></tr>${rows.join("")}</table>`;
    }
    html += sec(3, !!m.nextPage, "Next page", m.nextPage ? `“${m.nextPage.text || m.nextPage.selectors[0][0]}”` : "not marked");
    ui.getElementById("marks").innerHTML = html;
    const fields = m.fields.map((f) => f.field);
    const dd = ui.getElementById("dedupe");
    if (SCHEMA === "custom") {
      // Custom keys: Items are told apart by all their values unless the user picks one key.
      const chosen = state.dedupeExplicit && fields.includes(state.dedupeKey) ? state.dedupeKey : "";
      dd.innerHTML = [`<option value="">All values (default)</option>`]
        .concat(fields.map((f) => `<option value="${escapeHtml(f)}" ${f === chosen ? "selected" : ""}>${escapeHtml(f)}</option>`))
        .join("");
      if ((state.dedupeKey || "") !== chosen) {
        state.dedupeKey = chosen || null;
        send("mark", { kind: "dedupeKey", value: chosen });
      }
      return;
    }
    // Until the user picks one, keep choosing the default key the Workflow would get, or the first field meanwhile.
    const preferred = FIELDS.defaultDedupeKeys.find((k) => fields.includes(k)) || fields[0];
    const chosen = state.dedupeExplicit && fields.includes(state.dedupeKey) ? state.dedupeKey : preferred;
    dd.innerHTML = fields.map((f) => `<option value="${escapeHtml(f)}" ${f === chosen ? "selected" : ""}>${escapeHtml(f)}</option>`).join("");
    if (chosen && chosen !== state.dedupeKey) {
      state.dedupeKey = chosen;
      send("mark", { kind: "dedupeKey", value: chosen });
    }
  }

  async function finish() {
    const missing = SCHEMA === "filings" ? FIELDS.requiredFilingsFields.filter((r) => !state.marks.fields.some((f) => f.field === r)) : [];
    if (missing.length) {
      setStatus(`Mark ${missing.join(", ")} before finishing.`, "error");
      return;
    }
    if (!state.marks.fields.length) {
      setStatus("Mark at least one value (“Mark field”) before finishing.", "error");
      return;
    }
    const btn = ui.getElementById("finish");
    if (btn.disabled) return;
    const label = btn.textContent;
    btn.disabled = true;
    btn.innerHTML = `<span class="spin"></span>${state.coach ? "Checking…" : "Saving…"}`;
    setStatus(state.coach ? "Checking your recording: progress is shown in the tutorial panel." : "Saving recording…");
    let r;
    try {
      r = await send("finish");
    } finally {
      btn.disabled = false;
      btn.textContent = label;
    }
    if (r && r.rejected) setStatus(r.rejected, "error");
    else if (r && r.kept) setStatus("Checked: see the tutorial panel.", "ok");
    else setStatus("Recording saved. You can close the browser.", "ok");
  }

  async function init() {
    try {
      const s = await send("state");
      if (s) state = s;
    } catch {
      /* node side not ready */
    }
    buildOverlay();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
