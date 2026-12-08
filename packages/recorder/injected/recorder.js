/*
 * Injected into every page of a recording session (Playwright addInitScript). Plain browser JS, no build step.
 *
 * - Record mode: reports click / change / Enter actions with several locator candidates + a fingerprint + a trimmed DOM snapshot.
 * - Annotation modes (toolbar, bottom-right): mark 2 list items, mark fields (with "parent" to widen the selection),
 *   mark the next-page control, pick the dedupe key, finish.
 * - Once a list is marked, every entry it matches gets a dashed outline; saved fields show their row 1 and row 2 values.
 * - Optional coach panel (guided tutorial) above the toolbar, rendered from views Node pushes.
 * Node side bindings: __wcAction, __wcMark (may refuse a mark), __wcState, __wcFinish, __wcCoach (see src/session.ts).
 * Recording state (marks, mode) lives in Node so it survives page navigations.
 */
(() => {
  if (window.top !== window || window.__wcRecorderLoaded) return;
  window.__wcRecorderLoaded = true;

  const CFG = window.__wcConfig || { selectorAttribute: "data-testid" };
  const ROOT_FIELDS = [
    "filing_id", "title", "document_url", "filing_date", "filing_type", "company_name",
    "company_identifier", "identifier_type", "period_end", "language",
  ];
  const HOST_ID = "__wc-overlay-host";
  const MAX_TEXT = 80;

  // ── Utilities ──────────────────────────────────────────────────────────────

  const isOverlay = (el) => !!el && (el.id === HOST_ID || (el.getRootNode && el.getRootNode().host && el.getRootNode().host.id === HOST_ID));
  const eventTarget = (e) => {
    const path = e.composedPath ? e.composedPath() : [e.target];
    if (path.some((n) => n && n.id === HOST_ID)) return null;
    return path.find((n) => n instanceof Element) || null;
  };
  const cleanText = (s) => (s || "").replace(/\s+/g, " ").trim();
  const visibleText = (el) => cleanText(el.innerText !== undefined ? el.innerText : el.textContent);
  const cssEscape = (s) => (window.CSS && CSS.escape ? CSS.escape(s) : String(s).replace(/[^a-zA-Z0-9_-]/g, "\\$&"));
  const attrValue = (s) => String(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"');

  // Ids/classes that look generated (hashes, long digit runs) make brittle selectors.
  const stableToken = (t) => !!t && t.length < 40 && !/\d{3,}/.test(t) && !/^(css|sc|jsx|tw)-[a-z0-9]+$/i.test(t) && !/[A-Z0-9]{6,}/.test(t);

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

  /** One step of a CSS path: tag + stable id/classes/attributes, plus :nth-of-type if needed among siblings. */
  function cssStep(el, preferUniqueIn) {
    const tag = el.tagName.toLowerCase();
    if (el.id && stableToken(el.id) && unique(document, `#${cssEscape(el.id)}`)) return { sel: `#${cssEscape(el.id)}`, anchored: true };
    const classes = Array.from(el.classList).filter(stableToken).slice(0, 3).map((c) => `.${cssEscape(c)}`).join("");
    let sel = tag + classes;
    const attr = CFG.selectorAttribute && el.getAttribute(CFG.selectorAttribute);
    if (attr) sel = `${tag}[${CFG.selectorAttribute}="${attrValue(attr)}"]`;
    if (preferUniqueIn && unique(preferUniqueIn, sel)) return { sel, anchored: false };
    const parent = el.parentElement;
    if (parent) {
      const sameTag = Array.from(parent.children).filter((c) => c.tagName === el.tagName);
      const sameSel = Array.from(parent.children).filter((c) => c.matches(sel));
      if (sameSel.length > 1) sel += `:nth-of-type(${sameTag.indexOf(el) + 1})`;
    }
    return { sel, anchored: false };
  }

  /** Shortest CSS path from `root` (document or an element) that matches only `el`. */
  function cssPath(el, root) {
    const scope = root || document;
    const parts = [];
    let cur = el;
    while (cur && cur !== scope && cur.nodeType === 1 && cur !== document.documentElement) {
      const step = cssStep(cur, scope);
      parts.unshift(step.sel);
      const candidate = parts.join(" > ");
      if (step.anchored || unique(scope, candidate)) {
        // Try to drop the middle of the chain for a shorter, sturdier selector.
        if (parts.length > 1 && unique(scope, `${parts[0]} ${parts[parts.length - 1]}`)) return `${parts[0]} ${parts[parts.length - 1]}`;
        return candidate;
      }
      cur = cur.parentElement;
    }
    return parts.join(" > ") || null;
  }

  function xpath(el) {
    const parts = [];
    let cur = el;
    while (cur && cur.nodeType === 1) {
      const attr = CFG.selectorAttribute && cur.getAttribute(CFG.selectorAttribute);
      const tag = cur.tagName.toLowerCase();
      if (attr) {
        parts.unshift(`//${tag}[@${CFG.selectorAttribute}="${attr}"]`);
        break;
      }
      if (cur.id && stableToken(cur.id)) {
        parts.unshift(`//*[@id="${cur.id}"]`);
        break;
      }
      const sibs = cur.parentElement ? Array.from(cur.parentElement.children).filter((c) => c.tagName === cur.tagName) : [cur];
      parts.unshift(`/${tag}${sibs.length > 1 ? `[${sibs.indexOf(cur) + 1}]` : ""}`);
      cur = cur.parentElement;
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
    push(cssPath(el, document));
    push(xpath(el));
    return out;
  }

  /** Selectors for `el` relative to `scopeEl`, checked to also find a matching element inside `otherScope` when given. */
  function relativeSelectors(el, scopeEl, otherScope) {
    if (el === scopeEl) return [];
    const out = [];
    const push = (s) => {
      if (!s || out.some((o) => o[0] === s)) return;
      try {
        if (scopeEl.querySelectorAll(s).length !== 1 || scopeEl.querySelector(s) !== el) return;
        if (otherScope && !otherScope.querySelector(s)) return;
      } catch {
        return;
      }
      out.push([s]);
    };
    const tag = el.tagName.toLowerCase();
    Array.from(el.classList).filter(stableToken).forEach((c) => push(`${tag}.${cssEscape(c)}`));
    Array.from(el.classList).filter(stableToken).forEach((c) => push(`.${cssEscape(c)}`));
    Array.from(el.attributes)
      .filter((a) => a.name.startsWith("data-") || a.name === "itemprop" || a.name === "datetime")
      .forEach((a) => push(`${tag}[${a.name}]`));
    push(tag);
    push(cssPath(el, scopeEl));
    return out;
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
    const text = visibleText(el).slice(0, 200);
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

  let mode = "record";
  const send = (name, payload) => (window[name] ? window[name](payload) : Promise.resolve());

  function reportAction(step, el) {
    send("__wcAction", { step, url: location.href, label: visibleText(el).slice(0, MAX_TEXT), dom: trimmedDom() });
  }

  document.addEventListener(
    "click",
    (e) => {
      const el = eventTarget(e);
      if (!el) return;
      if (mode !== "record") {
        e.preventDefault();
        e.stopImmediatePropagation();
        onMarkClick(el);
        return;
      }
      // Report the interactive element the user meant (the link, not the <span> inside it).
      const clickable = el.closest(INTERACTIVE);
      const target = clickable || el;
      const r = target.getBoundingClientRect();
      reportAction(
        {
          type: "click",
          selectors: selectorsFor(target),
          fingerprint: fingerprint(target),
          offsetX: Math.max(0, Math.round(e.clientX - r.left)),
          offsetY: Math.max(0, Math.round(e.clientY - r.top)),
          interactive: !!clickable || getComputedStyle(el).cursor === "pointer",
        },
        target,
      );
    },
    true,
  );
  for (const type of ["mousedown", "mouseup", "pointerdown", "pointerup"]) {
    document.addEventListener(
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
  document.addEventListener(
    "change",
    (e) => {
      const el = eventTarget(e);
      if (!el || mode !== "record" || !("value" in el)) return;
      if (el.type === "checkbox" || el.type === "radio") return; // captured as clicks
      reportAction({ type: "change", selectors: selectorsFor(el), fingerprint: fingerprint(el), value: String(el.value) }, el);
    },
    true,
  );
  document.addEventListener(
    "keydown",
    (e) => {
      const el = eventTarget(e);
      if (!el || mode !== "record" || e.key !== "Enter") return;
      if (!el.matches("input, textarea, [contenteditable]")) return;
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
  const signature = (el) => el.tagName + "|" + Array.from(el.classList).filter(stableToken).sort().join(".");
  /** A table cell stands for its row. */
  const liftCell = (el) => (el.closest && el.closest("td, th") ? el.closest("td, th").parentElement : el);
  const isHeaderRow = (el) => el.tagName === "TR" && !el.querySelector(":scope > td");

  /** Nearest ancestor-or-self that repeats among its siblings (a row, a list item, a card). */
  function repeatedAncestor(el) {
    for (let cur = el; cur && cur.parentElement && cur !== document.body; cur = cur.parentElement) {
      const sig = signature(cur);
      const same = Array.from(cur.parentElement.children).filter((c) => signature(c) === sig && !isHeaderRow(c));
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
    const lca = itemA.parentElement;
    const tag = itemA.tagName.toLowerCase();
    const shared = Array.from(itemA.classList).filter((c) => itemB.classList.contains(c) && stableToken(c));
    const sharedAttrs = Array.from(itemA.attributes).map((x) => x.name).filter((n) => n.startsWith("data-") && itemB.hasAttribute(n));
    const container = cssPath(lca, document);
    const base = tag === "tr" ? "tr:has(> td)" : tag; // never the header row
    const candidates = [];
    const add = (sel) => {
      try {
        const found = Array.from(document.querySelectorAll(sel));
        if (found.includes(itemA) && found.includes(itemB) && found.every((f) => f.parentElement === lca) && !candidates.some((c) => c[0] === sel)) {
          candidates.push([sel]);
        }
      } catch {
        /* invalid selector */
      }
    };
    if (container) {
      if (shared.length) add(`${container} > ${tag}.${shared.map(cssEscape).join(".")}`);
      sharedAttrs.forEach((n) => add(`${container} > ${tag}[${n}]`));
      add(`${container} > ${base}`);
    }
    if (shared.length) add(`${tag}.${shared.map(cssEscape).join(".")}`);
    sharedAttrs.forEach((n) => add(`${tag}[${n}]`));
    if (!candidates.length) return { error: "Could not find a selector that matches only the list items." };
    const count = document.querySelectorAll(candidates[0][0]).length;
    return { itemA, itemB, itemSelectors: candidates, count, note };
  }

  function itemFor(el) {
    const list = state.marks.list;
    if (!list || listItems.length < 2) return null;
    for (const [i, item] of listItems.entries()) if (item.contains(el)) return { item, index: i, other: listItems[1 - i] };
    return null;
  }

  function fieldMark(el, field, attribute) {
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
      itemIndex: inItem ? inItem.index : undefined,
      at: Date.now(),
    };
    if (inItem) {
      mark.relativeSelectors = relativeSelectors(el, inItem.item, inItem.other);
      if (!mark.relativeSelectors.length && el !== inItem.item) mark.relativeSelectors = [[cssPath(el, inItem.item)]];
      if (el === inItem.item) mark.relativeSelectors = []; // the item element itself
      // Golden value for the other marked item, read through the relative selector.
      const otherEl = el === inItem.item ? inItem.other : mark.relativeSelectors[0] && inItem.other.querySelector(mark.relativeSelectors[0][0]);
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
    host.style.cssText = "position:fixed;right:16px;bottom:16px;z-index:2147483647;";
    const root = host.attachShadow({ mode: "open" });
    root.innerHTML = `
      <style>
        * { box-sizing: border-box; font: 13px/1.4 system-ui, sans-serif; }
        .panel, .coach { position: relative; z-index: 1; }
        .panel { background: #111827; color: #f9fafb; border-radius: 10px; padding: 10px; width: 340px; box-shadow: 0 8px 24px rgba(0,0,0,.35); }
        .row { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 6px; }
        button { background: #374151; color: #f9fafb; border: 0; border-radius: 6px; padding: 5px 8px; cursor: pointer; }
        button.active { background: #2563eb; }
        button.primary { background: #16a34a; }
        select, input { width: 100%; margin-top: 4px; padding: 4px; border-radius: 4px; border: 0; color: #111; }
        .status { margin-top: 6px; color: #d1d5db; min-height: 1.4em; }
        .marks { margin-top: 6px; max-height: 140px; overflow: auto; color: #e5e7eb; }
        .marks div { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .form { display: none; margin-top: 8px; background: #1f2937; padding: 8px; border-radius: 6px; }
        .title { font-weight: 600; }
        .coach { display: none; background: #fffbeb; color: #1f2937; border: 2px solid #f59e0b; border-radius: 10px; padding: 10px 12px;
                 width: 340px; margin-bottom: 8px; box-shadow: 0 8px 24px rgba(0,0,0,.25); max-height: 60vh; overflow: auto; }
        .coach .c-title { font-weight: 700; }
        .coach .c-progress { color: #92400e; font-size: 12px; }
        .coach .c-text { margin-top: 6px; white-space: pre-line; }
        .coach .c-feedback { display: none; margin-top: 8px; padding: 6px 8px; border-radius: 6px; white-space: pre-line; }
        .coach .c-feedback.ok { display: block; background: #dcfce7; color: #14532d; }
        .coach .c-feedback.error { display: block; background: #fee2e2; color: #7f1d1d; }
        .coach .c-feedback.info { display: block; background: #e0f2fe; color: #0c4a6e; }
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
      <div class="coach" id="coach">
        <div class="c-title" id="coach-title"></div>
        <div class="c-progress" id="coach-progress"></div>
        <div class="c-text" id="coach-text"></div>
        <div class="c-feedback" id="coach-feedback"></div>
        <div id="coach-extra"></div>
        <div class="row" id="coach-buttons"></div>
      </div>
      <div class="panel" part="panel">
        <div class="title">● Recording</div>
        <div class="row">
          <button data-mode="record" class="active">Record</button>
          <button data-mode="list">Mark list items</button>
          <button data-mode="field">Mark field</button>
          <button data-mode="next">Mark next page</button>
        </div>
        <div class="form" id="field-form">
          <div id="field-el"></div>
          <button id="parent" title="Select the parent element">Parent ↑</button>
          <label>Field<select id="field-name">${ROOT_FIELDS.map((f) => `<option value="${f}">${f}</option>`).join("")}<option value="__extra">extra_info…</option></select></label>
          <input id="extra-name" placeholder="extra_info key (snake_case)" style="display:none">
          <label>Value from<select id="field-attr"></select></label>
          <div class="row"><button id="save-field" class="primary">Save field</button><button id="cancel-field">Cancel</button></div>
        </div>
        <div class="marks" id="marks"></div>
        <label>Dedupe key<select id="dedupe"></select></label>
        <div class="row"><button id="finish" class="primary">Finish recording</button></div>
        <div class="status" id="status">Click through the site. Then mark the list, fields and next page.</div>
      </div>
      <div id="highlight" style="position:fixed;pointer-events:none;border:2px solid #2563eb;background:rgba(37,99,235,.12);display:none;"></div>`;
    (document.body || document.documentElement).appendChild(host);
    ui = root;

    root.querySelectorAll("[data-mode]").forEach((b) => b.addEventListener("click", () => setMode(b.dataset.mode)));
    root.getElementById("field-name").addEventListener("change", (e) => {
      root.getElementById("extra-name").style.display = e.target.value === "__extra" ? "block" : "none";
    });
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
    root.getElementById("coach-buttons").addEventListener("click", (e) => {
      const b = e.target.closest && e.target.closest("[data-coach]");
      if (b) send("__wcCoach", { button: b.dataset.coach });
    });
    document.addEventListener("mousemove", (e) => {
      if (mode === "record") return;
      const el = eventTarget(e);
      if (el) highlight(el);
    }, true);
    window.addEventListener("scroll", drawOutlines, true);
    window.addEventListener("resize", drawOutlines);
    setInterval(drawOutlines, 500); // lists rendered by scripts change under us
    renderMarks();
    renderCoach(state.coach || null);
  }

  /** Sends a mark to Node, which may refuse it (tutorial). Returns true when the mark was kept. */
  async function commit(kind, value, extra) {
    let r;
    try {
      r = await send("__wcMark", Object.assign({ kind, value }, extra || {}));
    } catch {
      r = undefined;
    }
    if (r && r.rejected) {
      setStatus(r.rejected);
      return false;
    }
    return true;
  }

  function setStatus(text) {
    if (ui) ui.getElementById("status").textContent = text;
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

  const escapeHtml = (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

  /** Coach panel (guided tutorial). Node pushes views with __wcCoachRender and serves the last one in __wcState. */
  function renderCoach(view) {
    if (!ui) return;
    state.coach = view;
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
  }
  window.__wcCoachRender = renderCoach;

  function setMode(m) {
    mode = m;
    ui.querySelectorAll("[data-mode]").forEach((b) => b.classList.toggle("active", b.dataset.mode === m));
    highlight(null);
    closeFieldForm();
    const help = {
      record: "Recording clicks and inputs.",
      list: "Click the same value (e.g. the date) in two different rows of the list.",
      field: "Click a value inside row 1 or row 2 of the marked list (or anywhere on the page).",
      next: "Click the “Next” control (not a page number).",
    };
    setStatus(help[m]);
  }

  async function onMarkClick(el) {
    if (mode === "list") {
      if (listItems.length >= 2) listItems.length = 0; // re-marking the list
      listItems.push(el);
      if (listItems.length < 2) {
        setStatus("Now click the same value in another row.");
        return;
      }
      const g = generalize(listItems[0], listItems[1]);
      if (g.error) {
        listItems.length = 0;
        setStatus(g.error);
        return;
      }
      listItems[0] = g.itemA;
      listItems[1] = g.itemB;
      const list = {
        itemSelectors: g.itemSelectors,
        count: g.count,
        items: [g.itemA, g.itemB].map((it) => ({ selectors: selectorsFor(it), fingerprint: fingerprint(it) })),
        pageUrl: location.href,
        at: Date.now(),
      };
      if (!(await commit("list", list, { meta: { sameItem: !!g.note } }))) {
        listItems.length = 0;
        highlight(null);
        return;
      }
      state.marks.list = list;
      renderMarks();
      drawOutlines();
      setMode("field");
      setStatus(`${g.note}List marked: ${g.count} entries found (dashed boxes). Now mark fields inside row 1 or row 2.`);
      highlight(g.itemA);
    } else if (mode === "field") {
      openFieldForm(el);
    } else if (mode === "next") {
      const target = el.closest(INTERACTIVE) || el;
      const text = visibleText(target);
      if (/^\d+$/.test(text)) {
        setStatus(`“${text}” is a page number. Click the “Next” control instead (the arrow or “Next page” link).`);
        return;
      }
      const next = { selectors: selectorsFor(target), fingerprint: fingerprint(target), text: text.slice(0, MAX_TEXT), at: Date.now() };
      if (!(await commit("nextPage", next))) return;
      state.marks.nextPage = next;
      renderMarks();
      setMode("record");
      setStatus("Next-page control marked.");
    }
  }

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
        .map((a) => `<option value="${a.name}">${a.name} = ${a.value.slice(0, 30).replace(/</g, "&lt;")}</option>`),
    );
    attrSel.innerHTML = options.join("");
    // Sensible defaults: links → href, <time> → datetime.
    if (el.hasAttribute("href")) attrSel.value = "href";
    else if (el.hasAttribute("datetime")) attrSel.value = "datetime";
  }

  function closeFieldForm() {
    pending = null;
    if (ui) ui.getElementById("field-form").style.display = "none";
    if (mode !== "record") highlight(null);
  }

  const short = (v) => `“${String(v).slice(0, 40)}”`;
  /** Values of a field mark for row 1 and row 2 (the two marked entries, in marking order). */
  const rowValues = (f) => (f.itemIndex === 1 ? [f.otherItemRawValue, f.rawValue] : [f.rawValue, f.otherItemRawValue]);

  async function saveField() {
    if (!pending) return;
    let field = ui.getElementById("field-name").value;
    if (field === "__extra") {
      const key = ui.getElementById("extra-name").value.trim();
      if (!/^[a-z][a-z0-9_]*$/.test(key)) {
        setStatus("extra_info key must be snake_case, e.g. category.");
        return;
      }
      field = `extra_info.${key}`;
    }
    let attribute = ui.getElementById("field-attr").value || undefined;
    let el = pending;
    if (/(^|_)url$/.test(field) && attribute !== "href") {
      // A URL is the link's address, not its text: use the link itself (the clicked one, or the only one inside).
      const links = el.matches("a[href]") ? [el] : el.closest("a[href]") ? [el.closest("a[href]")] : Array.from(el.querySelectorAll("a[href]"));
      if (links.length !== 1) {
        setStatus(links.length ? "There are several links here: click the document link itself." : "No link here: click the document link itself.");
        return;
      }
      el = links[0];
      attribute = "href";
    }
    const mark = fieldMark(el, field, attribute);
    if (!(await commit("field", mark))) return;
    fieldEls.set(mark.id, el);
    state.marks.fields = state.marks.fields.filter((f) => f.field !== field).concat(mark);
    closeFieldForm();
    renderMarks();
    if (mark.inItem) {
      const [r1, r2] = rowValues(mark);
      if (mark.otherItemRawValue == null) {
        const other = (mark.itemIndex ?? 0) === 0 ? 2 : 1;
        setStatus(`⚠ Saved ${field} = ${short(mark.rawValue)}, but nothing matching was found in row ${other}. ` +
          "This rule may not work for the other rows: try “Parent ↑” or click a different element.");
      } else setStatus(`Saved ${field}. Row 1: ${short(r1)} · Row 2: ${short(r2)}`);
    } else if (state.marks.list) {
      setStatus(`Saved ${field} = ${short(mark.rawValue)} as a page value (outside the marked rows): every filing gets this same value.`);
    } else setStatus(`Saved ${field} = ${short(mark.rawValue)}.`);
  }

  function renderMarks() {
    if (!ui) return;
    const m = state.marks;
    const lines = [];
    if (m.list) lines.push(`List: ${m.list.count} entries · ${m.list.itemSelectors[0][0]}`);
    m.fields.forEach((f) => {
      if (!f.inItem) return lines.push(`${f.field}: ${String(f.rawValue).slice(0, 40)} (page value)`);
      const [r1, r2] = rowValues(f);
      lines.push(`${f.field}: ${String(r1).slice(0, 24)} | ${r2 == null ? "⚠ not in row 2" : String(r2).slice(0, 24)}`);
    });
    if (m.nextPage) lines.push(`Next page: ${m.nextPage.text || m.nextPage.selectors[0][0]}`);
    ui.getElementById("marks").innerHTML = lines.map((l) => `<div>${escapeHtml(l)}</div>`).join("");
    const fields = m.fields.map((f) => f.field);
    const dd = ui.getElementById("dedupe");
    // Until the user picks one, keep choosing the best key marked so far (an id, then the document URL).
    const preferred = fields.includes("filing_id") ? "filing_id" : fields.includes("document_url") ? "document_url" : fields[0];
    const chosen = state.dedupeExplicit && fields.includes(state.dedupeKey) ? state.dedupeKey : preferred;
    dd.innerHTML = fields.map((f) => `<option value="${f}" ${f === chosen ? "selected" : ""}>${f}</option>`).join("");
    if (chosen && chosen !== state.dedupeKey) {
      state.dedupeKey = chosen;
      send("__wcMark", { kind: "dedupeKey", value: chosen });
    }
  }

  async function finish() {
    if (!state.marks.fields.some((f) => f.field === "document_url")) {
      setStatus("Mark the document link (document_url) before finishing.");
      return;
    }
    setStatus("Saving recording…");
    const r = await send("__wcFinish", { url: location.href });
    if (r && r.rejected) setStatus(r.rejected);
    else if (r && r.kept) setStatus("Checked: see the tutorial panel.");
    else setStatus("Recording saved. You can close the browser.");
  }

  async function init() {
    try {
      const s = await send("__wcState", {});
      if (s) state = s;
    } catch {
      /* node side not ready */
    }
    buildOverlay();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
