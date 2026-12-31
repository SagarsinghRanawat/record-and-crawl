/**
 * Finds the marked entries on a page by the values that were marked, and reads their markup and that of a few others of
 * the same List. It runs in a JavaScript world of its own (compare-entries.ts), so the website cannot change what it
 * says. It only reads: nothing is copied into the page or scrolled, so no script of the website runs because of it.
 *
 * Evaluates to { read }. Null means that the marked entries, or without a List the marked Fields, are not on the page.
 */
(() => {
  const OTHER_ENTRIES = 5;
  /** Entries of one parent that are paired: a value such as a dash can fit every one of thousands. */
  const MAX_PAIRED = 300;
  /** Places shown when the marks fit several, for the List and for a Field. */
  const MAX_PLACES = 3;
  const MAX_TEXT = 200;
  const MAX_AROUND_TAG = 500;
  const MAX_AROUND = 40;
  /** The recorder keeps this much of a text or an attribute in a fingerprint. */
  const RECORDED_LENGTH = 200;
  const LEFT_OUT = new Set(["script", "style", "noscript", "template"]);
  const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);

  // A form's inputs stand in for its own properties (an input named "children"), so those are read through the prototype.
  const getter = (owner, name) => {
    const { get } = Object.getOwnPropertyDescriptor(owner.prototype, name);
    return (el) => get.call(el);
  };
  const childElements = getter(Element, "children");
  const childrenOf = (el) => Array.from(childElements(el));
  const parentOf = getter(Node, "parentElement");
  const nodesOf = getter(Node, "childNodes");
  const tagNameOf = getter(Element, "tagName");
  const tagOf = (el) => tagNameOf(el).toLowerCase();
  /** Without a namespace prefix, so a script is a script inside a drawing too. */
  const localNameOf = getter(Element, "localName");
  const attributesOf = getter(Element, "attributes");
  const attributeOf = (el, name) => Element.prototype.getAttribute.call(el, name);
  const textOf = getter(HTMLElement, "innerText");
  const contains = (el, other) => Node.prototype.contains.call(el, other);
  const boxOf = (el) => Element.prototype.getBoundingClientRect.call(el);
  const clean = (text) => String(text || "").replace(/\s+/g, " ").trim();

  /** True when an element, or something in it, takes up room on the part of the page that can be scrolled to. */
  function hasRoom(el) {
    const box = boxOf(el);
    const isReachable = box.right + window.scrollX > 0 && box.bottom + window.scrollY > 0;
    return (box.width >= 1 && box.height >= 1 && isReachable) || childrenOf(el).some(hasRoom);
  }

  /** True when a box around the element is closed to (nearly) nothing and hides what does not fit, as a folded panel does. */
  function isFoldedAway(el) {
    for (let cur = el; cur && cur !== document.body; cur = parentOf(cur)) {
      const box = boxOf(cur);
      if ((box.width <= 1 || box.height <= 1) && getComputedStyle(cur).overflow !== "visible") return true;
    }
    return false;
  }

  /**
   * True when a person could see the element. One that something else covers counts: on a fresh visit a cookie notice may
   * lie over the marked entries.
   */
  const isShown = (el) =>
    Element.prototype.checkVisibility.call(el, { opacityProperty: true, visibilityProperty: true }) && hasRoom(el) && !isFoldedAway(el);

  /** The deepest elements whose whole text is `value`. */
  function elementsWithText(value, readText) {
    const found = [];
    const open = [document.body];
    for (const el of open) {
      const inner = childrenOf(el).filter((child) => readText(child).includes(value));
      open.push(...inner);
      if (readText(el) === value && !inner.some((child) => readText(child) === value)) found.push(el);
    }
    return found;
  }

  const elementsWithAttribute = (name, value) =>
    Array.from(document.querySelectorAll(`[${CSS.escape(name)}]`)).filter((el) => attributeOf(el, name) === value);

  const elementsWith = ({ attribute, value }, readText) =>
    (attribute ? elementsWithAttribute(attribute, value) : elementsWithText(clean(value), readText)).filter(isShown);

  /** The elements with the tag of a marked entry that hold all of its values. */
  function findEntries({ values }, tag, readText) {
    const [holders, ...others] = values.map((value) => elementsWith(value, readText)).sort((a, b) => a.length - b.length);
    const holdsAll = (el) => others.every((group) => group.some((holder) => contains(el, holder)));
    const found = new Set();
    for (const holder of holders) {
      for (let el = holder; el; el = parentOf(el)) if (tagOf(el) === tag && !found.has(el) && holdsAll(el)) found.add(el);
    }
    return Array.from(found);
  }

  /**
   * What an element has in common with an entry as it was recorded, one bit for each thing: its whole text, and its
   * attributes. An attribute that neither has counts too: a class can also tell where the marked entry is not.
   */
  function likeness(el, recorded, readText) {
    const names = Array.from(new Set(["id", "class", "role", ...Object.keys(recorded.attributes)])).slice(0, 30);
    const attribute = (name) => attributeOf(el, name)?.slice(0, RECORDED_LENGTH);
    const text = readText(el).slice(0, RECORDED_LENGTH) === recorded.text ? 1 : 0;
    return names.reduce((bits, name, i) => (attribute(name) === recorded.attributes[name] ? bits | (2 << i) : bits), text);
  }

  /** The entries by their parent, those with the recorded text first. */
  function byParent(entries) {
    const groups = new Map();
    for (const entry of entries.sort((a, b) => (b.likeness & 1) - (a.likeness & 1))) {
      const parent = parentOf(entry.el);
      groups.set(parent, [...(groups.get(parent) || []), entry].slice(0, MAX_PAIRED));
    }
    return groups;
  }

  /** Every place the marks fit: two entries side by side, as the recorder marks them, or one when only one has values. */
  function findFits({ tag, entries }, readText) {
    const [first, second] = entries.map((recorded) =>
      findEntries(recorded, tag, readText).map((el) => ({ el, likeness: likeness(el, recorded, readText) })),
    );
    if (!second) return first.map((entry) => [entry]);
    const seconds = byParent(second);
    return Array.from(byParent(first)).flatMap(([parent, group]) =>
      group.flatMap((a) => (seconds.get(parent) || []).filter((b) => b.el !== a.el).map((b) => [a, b])),
    );
  }

  /**
   * The fits that no other one beats. One beats another when it has everything in common with the Recording that the other
   * has, and more: anything less clear is left for the agent to decide.
   */
  function bestFits(fits) {
    const byLikeness = new Map();
    for (const fit of fits) {
      const key = fit.map((entry) => entry.likeness).join();
      byLikeness.set(key, [...(byLikeness.get(key) || []), fit]);
    }
    const groups = Array.from(byLikeness.values());
    const beats = ([one], [other]) => one !== other && one.every((entry, i) => (entry.likeness & other[i].likeness) === other[i].likeness);
    const best = groups.filter((group) => !groups.some((other) => beats(other, group))).flat();
    // Two entries with the same values fit both ways around: that is one place.
    const seen = new Map();
    return best.filter(([a, b]) => {
      if (b && seen.get(b.el)?.has(a.el)) return false;
      if (b) seen.set(a.el, (seen.get(a.el) || new Set()).add(b.el));
      return true;
    });
  }

  const cut = (text, limit) => (text.length > limit ? `${text.slice(0, limit)}… (cut here: ${text.length - limit} more characters left out)` : text);
  const shorten = (text) => (text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}… (${text.length - MAX_TEXT} more characters left out)` : text);
  const escape = (text) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

  function openingTag(el) {
    const attributes = Array.from(attributesOf(el)).map((a) => ` ${a.name}="${escape(shorten(clean(a.value))).replace(/"/g, "&quot;")}"`);
    return `<${tagOf(el)}${attributes.join("")}>`;
  }

  function markupOf(node) {
    if (node.nodeType === Node.TEXT_NODE) return escape(shorten(node.data.replace(/\s+/g, " ")));
    if (node.nodeType !== Node.ELEMENT_NODE) return "";
    const name = localNameOf(node).toLowerCase();
    if (LEFT_OUT.has(name)) return `<!-- ${name} left out -->`;
    if (VOID.has(name)) return openingTag(node);
    return `${openingTag(node)}${Array.from(nodesOf(node)).map(markupOf).join("")}</${tagOf(node)}>`;
  }

  /** The opening tags of what is around an element, outermost first, each with its place among its siblings. */
  function around(el) {
    const tags = [];
    for (let cur = parentOf(el); cur; cur = parentOf(cur)) {
      const siblings = parentOf(cur) ? childrenOf(parentOf(cur)) : [cur];
      tags.unshift({ tag: cut(openingTag(cur), MAX_AROUND_TAG), place: siblings.indexOf(cur) + 1, of: siblings.length });
    }
    return { leftOut: Math.max(0, tags.length - MAX_AROUND), tags: tags.slice(-MAX_AROUND) };
  }

  /** A few of `all`, spread from the first to the last. */
  function spread(all, count) {
    if (all.length <= count) return all;
    return Array.from({ length: count }, (_, i) => all[Math.round((i * (all.length - 1)) / (count - 1))]);
  }

  function describeEntries(fitting, limit) {
    const alike = childrenOf(parentOf(fitting[0])).filter((el) => tagOf(el) === tagOf(fitting[0]));
    const others = spread(alike.filter((el) => !fitting.includes(el)), OTHER_ENTRIES);
    const describe = (el) => ({ place: alike.indexOf(el) + 1, markup: cut(markupOf(el), limit) });
    return { around: around(fitting[0]), count: alike.length, fitting: fitting.map(describe), others: others.map(describe) };
  }

  /** The place the marks fit, or the first few when the Recording does not tell them apart: of different Lists, if it can. */
  function describeList(fits, limit) {
    const parents = new Set();
    const isNewList = ([{ el }]) => !parents.has(parentOf(el)) && !!parents.add(parentOf(el));
    const ofDifferentLists = fits.filter(isNewList);
    const shown = [...ofDifferentLists, ...fits.filter((fit) => !ofDifferentLists.includes(fit))].slice(0, MAX_PLACES);
    return {
      fits: fits.length,
      hasRecordedText: fits[0].every((entry) => entry.likeness & 1),
      places: shown.map((fit) => describeEntries(fit.map((entry) => entry.el), Math.floor(limit / shown.length))),
    };
  }

  function describeField(field, limit, readText) {
    const elements = elementsWith(field, readText);
    const places = elements.slice(0, MAX_PLACES).map((el) => ({ around: around(el), markup: cut(markupOf(el), limit) }));
    return { name: field.name, count: elements.length, places };
  }

  /** `list`: the tag of its entries, and the values, text and attributes of the marked ones, or null. `fields`: the marked Fields outside the List. */
  function read({ list, fields, limit }) {
    if (!document.body) return null;
    const texts = new Map();
    const readText = (el) => {
      if (!texts.has(el)) texts.set(el, clean(el instanceof HTMLElement ? textOf(el) : el.textContent));
      return texts.get(el);
    };
    const fits = list ? bestFits(findFits(list, readText)) : [];
    const found = fields.map((field) => describeField(field, limit, readText));
    const isMissing = list ? !fits.length : !found.some((field) => field.count);
    return isMissing ? null : { list: list ? describeList(fits, limit) : null, fields: found };
  }

  return { read };
})()
