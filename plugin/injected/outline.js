/**
 * Describes the page to an agent as lines: what is on it, and which element each line stands for. It runs in a JavaScript
 * world of its own (page-view.ts), so the website cannot change what it says or call it. It only reads, except for
 * `offerOnly`, which prepares a drop-down for one key press.
 *
 * Evaluates to { read, describe, offerOnly }. A line: { depth, selector, role, text, notes }.
 */
(() => {
  const MAX_TEXT = 160;
  const MAX_LINES = 350;
  /** Entries shown of a run of alike elements: short ones (a menu) are nearly all shown, rows of a table only a few. */
  const SHORT_ENTRIES = 40;
  const LONG_ENTRIES = 3;
  const SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "HEAD", "LINK", "META", "BR", "HR", "PATH", "DEFS"]);
  const ROLES = { A: "link", BUTTON: "button", SUMMARY: "button", SELECT: "select", TEXTAREA: "text box", IFRAME: "frame", IMG: "image" };
  const WIDGET_ROLES = new Set(["link", "button", "tab", "menuitem", "option", "checkbox", "radio", "switch", "combobox"]);
  const SECRET =
    /pass(word|code|phrase)|card.?(number|no\b)|credit.?card|\bcv[vc]2?\b|security.?code|\biban\b|account.?(number|no\b)|sort.?code|routing.?number|\bpin\b|\botp\b|one.?time.?(code|password)/i;

  // A form's inputs stand in for its own properties (an input named "children"), so those are read through the prototype.
  const getter = (owner, name) => {
    const { get } = Object.getOwnPropertyDescriptor(owner.prototype, name);
    return (el) => get.call(el);
  };
  const childrenOf = getter(Element, "children");
  const parentOf = getter(Node, "parentElement");
  const nodesOf = getter(Node, "childNodes");
  const tagOf = getter(Element, "tagName");
  const textOf = getter(HTMLElement, "innerText");
  const classesOf = getter(Element, "classList");
  const attr = (el, name) => Element.prototype.getAttribute.call(el, name);

  const clean = (text) => {
    const line = String(text || "").replace(/\s+/g, " ").trim();
    return line.length > MAX_TEXT ? `${line.slice(0, MAX_TEXT)}…` : line;
  };
  const ownText = (el) => clean(Array.from(nodesOf(el)).filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.data).join(" "));
  const allText = (el) => clean(el instanceof HTMLElement ? textOf(el) : el.textContent);

  function selectorOf(el) {
    const steps = [];
    for (let cur = el; cur && cur !== document.documentElement; cur = parentOf(cur)) {
      steps.unshift(`:nth-child(${Array.from(childrenOf(parentOf(cur))).indexOf(cur) + 1})`);
    }
    return ["html", ...steps].join(" > ");
  }

  function roleOf(el) {
    const tag = tagOf(el);
    const role = attr(el, "role");
    if (tag === "INPUT") {
      if (["submit", "button", "image", "reset"].includes(el.type)) return "button";
      return ["checkbox", "radio"].includes(el.type) ? el.type : "text box";
    }
    if (role === "textbox" || role === "searchbox") return "text box";
    if (role && WIDGET_ROLES.has(role)) return role;
    if (tag === "A" && attr(el, "href") === null) return null;
    if (/^H[1-6]$/.test(tag)) return "heading";
    if (el.isContentEditable && !(parentOf(el) && parentOf(el).isContentEditable)) return "text box";
    return ROLES[tag] || null;
  }

  /** A label's own words: one that wraps a drop-down holds all its options too. */
  const labelsOf = (el) => ("labels" in el && el.labels ? Array.from(el.labels).map((label) => ownText(label) || label.textContent).join(" ") : "");

  /** A field for a password, a payment or a one-time code: an agent never types in one. */
  function isSecret(el) {
    if (roleOf(el) !== "text box") return false;
    if (el.type === "password" || getComputedStyle(el).webkitTextSecurity !== "none") return true;
    if (/^(cc-|.*password|one-time-code)/i.test(attr(el, "autocomplete") || "")) return true;
    const names = ["name", "id", "placeholder", "aria-label", "title"].map((name) => attr(el, name) || "");
    return SECRET.test([...names, labelsOf(el)].join(" ").replace(/[_-]/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2"));
  }

  function notesOf(el, role) {
    const notes = [];
    const note = (name, value) => {
      if (value) notes.push(`${name} ${JSON.stringify(clean(value))}`);
    };
    const href = attr(el, "href");
    if (href !== null) note("leads to", href);
    if (attr(el, "target") === "_blank") notes.push("opens a new tab");
    if (role === "text box") {
      if (isSecret(el)) notes.push("password or payment field: not for you");
      else note("holds", el.value);
    }
    if (role === "select") {
      const options = Array.from(el.options);
      note("chosen", options[el.selectedIndex] && options[el.selectedIndex].text);
      note("options", options.slice(0, 12).map((o) => o.text).join(" | ") + (options.length > 12 ? ` | … ${options.length} in all` : ""));
    }
    if (role === "checkbox" || role === "radio") notes.push(el.checked || attr(el, "aria-checked") === "true" ? "ticked" : "not ticked");
    if (role === "frame") notes.push("its contents cannot be read");
    if (tagOf(el) === "TIME") note("datetime", attr(el, "datetime"));
    if (attr(el, "aria-expanded") !== null) notes.push(attr(el, "aria-expanded") === "true" ? "open" : "closed");
    if (el.matches(":disabled, [aria-disabled=true]")) notes.push("disabled");
    return notes;
  }

  function nameOf(el, role) {
    if (role === "text box" || role === "select" || role === "checkbox" || role === "radio") {
      const label = clean(labelsOf(el) || attr(el, "aria-label") || attr(el, "placeholder") || attr(el, "name"));
      return label || (tagOf(el) === "INPUT" || role === "select" ? "" : allText(el));
    }
    if (role === "image") return clean(attr(el, "alt"));
    if (role === "frame") return clean(attr(el, "title") || attr(el, "src"));
    const text = role ? allText(el) : ownText(el);
    return text || clean(role ? attr(el, "aria-label") || attr(el, "title") || el.value : "");
  }

  function lineFor(el) {
    const role = roleOf(el);
    const text = nameOf(el, role);
    if (!text && (!role || role === "image" || role === "heading")) return null;
    return { role: role || "text", text, notes: notesOf(el, role) };
  }

  /** True when the line for `el` says all there is to say about it. */
  function saysItAll(el, line) {
    if (["text box", "select", "frame", "image"].includes(line.role)) return true;
    const textParts = Array.from(el.querySelectorAll("*")).filter((d) => ownText(d)).length + (ownText(el) ? 1 : 0);
    return line.role !== "text" && textParts <= 1 && !el.querySelector("a[href], button, input, select, textarea");
  }

  function visibility(el) {
    if (SKIP.has(tagOf(el).toUpperCase())) return "gone";
    const style = getComputedStyle(el);
    if (style.display === "none") return "gone";
    return style.display === "contents" || style.visibility !== "visible" ? "seen through" : "shown";
  }

  const signature = (el) => `${tagOf(el)}|${Array.from(classesOf(el)).sort().join(".")}`;
  const isHeaderRow = (el) => tagOf(el) === "TR" && !Array.from(childrenOf(el)).some((c) => tagOf(c) === "TD");

  /** Children by kind: how many siblings look the same. Three or more are the entries of a list, table or menu. */
  function runsIn(children) {
    const counts = new Map();
    for (const child of children) if (!isHeaderRow(child)) counts.set(signature(child), (counts.get(signature(child)) || 0) + 1);
    return counts;
  }

  function linesOf(el, depth, opts) {
    const seen = visibility(el);
    if (seen === "gone") return [];
    const line = seen === "shown" ? lineFor(el) : null;
    if (!line) return linesInside(el, depth, opts);
    const full = { depth, selector: selectorOf(el), ...line };
    return saysItAll(el, line) ? [full] : [full, ...linesInside(el, depth + 1, opts)];
  }

  function linesInside(el, depth, opts) {
    const children = Array.from(childrenOf(el)).filter((child) => visibility(child) !== "gone");
    const runs = runsIn(children);
    const runState = new Map();
    const out = [];
    for (const child of children) {
      const total = runs.get(signature(child)) || 0;
      // Cells of one row are alike too, but they are the parts of an entry, not entries.
      if (total < 3 || isHeaderRow(child) || ["TD", "TH", "OPTION"].includes(tagOf(child))) out.push(...linesOf(child, depth, opts));
      else addEntry(out, { child, total, depth, opts, runState });
    }
    return out;
  }

  function addEntry(out, { child, total, depth, opts, runState }) {
    const run = runState.get(signature(child)) || { shown: 0, limit: 0, skipped: null };
    runState.set(signature(child), run);
    if (run.skipped) {
      run.skipped.count += 1;
      run.skipped.text = `${run.skipped.count} more like these`;
      return;
    }
    if (run.limit && run.shown >= run.limit) {
      run.skipped = { depth, selector: null, role: "…", text: "1 more like these", notes: [], count: 1 };
      out.push(run.skipped);
      return;
    }
    const inside = linesOf(child, depth + 1, opts);
    if (!inside.length) return;
    run.shown += 1;
    if (!run.limit) run.limit = inside.length <= 2 ? SHORT_ENTRIES : LONG_ENTRIES;
    if (opts.all) run.limit = Infinity;
    // One line inside, or the entry's own line first: that line stands for the entry.
    if (inside.length === 1 || inside[0].selector === selectorOf(child)) {
      out.push(...inside.map((line) => ({ ...line, depth: line.depth - 1 })));
      return;
    }
    out.push({ depth, selector: selectorOf(child), role: "entry", text: `${run.shown} of ${total}`, notes: [] }, ...inside);
  }

  /** `within`: only this element. `find`: only lines that hold this text, from everywhere on the page. */
  function read({ within, find }) {
    const root = within ? document.querySelector(within) : document.body;
    if (!root) return { lines: [], cut: false };
    const everything = linesOf(root, 0, { all: !!find || !!within });
    const wanted = find ? everything.filter((l) => [l.text, ...l.notes].join(" ").toLowerCase().includes(find.toLowerCase())) : everything;
    return { lines: wanted.slice(0, MAX_LINES), cut: wanted.length > MAX_LINES };
  }

  /** The options a person could choose: not one that is disabled, by itself or with its group. */
  function choicesOf(select) {
    const isInDisabledGroup = (o) => parentOf(o) !== select && parentOf(o).disabled;
    return Array.from(select.options).filter((o) => !o.disabled && !isInDisabledGroup(o));
  }
  const isNamed = (name) => (o) => clean(o.text) === clean(name);

  /** What a line's element is now, to check it is still the one the agent saw. `choice`: how the wanted option stands. */
  function describe({ selector, option }) {
    const el = document.querySelector(selector);
    if (!el || visibility(el) === "gone") return null;
    const line = lineFor(el) || { role: "entry", text: "" };
    const { role, text } = line;
    const about = { role, text, isSecret: isSecret(el), isFile: el.type === "file", opensTab: opensTab(el), choice: null, options: [] };
    if (option === undefined || tagOf(el) !== "SELECT") return about;
    const options = choicesOf(el);
    const wanted = options.find(isNamed(option));
    return { ...about, choice: standingOf(wanted, el), options: options.slice(0, 60).map((o) => clean(o.text)) };
  }

  function standingOf(wanted, select) {
    if (!wanted) return "missing";
    return wanted === select.options[select.selectedIndex] ? "chosen" : "offered";
  }

  /**
   * Makes the wanted option the only one that pressing `key` can choose: the others are disabled and it is labelled with
   * the key. All of it is undone as the choice is made, before the website is told of it, or else when the key comes up.
   * False when the option is no longer there.
   */
  function offerOnly({ selector, option, key }) {
    const select = document.querySelector(selector);
    const choices = select ? choicesOf(select) : [];
    const wanted = choices.find(isNamed(option));
    if (!wanted) return false;
    const others = choices.filter((o) => o !== wanted);
    const label = attr(wanted, "label");
    const done = new AbortController();
    const undo = () => {
      done.abort();
      for (const other of others) other.disabled = false;
      if (label === null) wanted.removeAttribute("label");
      else wanted.label = label;
    };
    for (const other of others) other.disabled = true;
    wanted.label = key;
    for (const type of ["input", "keyup"]) window.addEventListener(type, undo, { capture: true, signal: done.signal });
    return true;
  }

  function opensTab(el) {
    const link = el.closest("a[target]");
    return !!link && link.target === "_blank";
  }

  return { read, describe, offerOnly };
})()
