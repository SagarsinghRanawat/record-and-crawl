/**
 * Finds the marked entries on a page by the values that were marked, and reads their markup and that of a few others of
 * the same List. It runs in a JavaScript world of its own (compare-entries.ts), so the website cannot change what it
 * says. It only reads: nothing is copied into the page, so no script of the website runs because of it.
 *
 * Evaluates to { read }. Null means that the marked entries, or without a List the marked Fields, are not on the page.
 */
(() => {
  const OTHER_ENTRIES = 5;
  /** Values that fit many elements (a dash) would give too many pairs to compare. */
  const MAX_CANDIDATES = 50;
  const MAX_FIELD_ELEMENTS = 3;
  const MAX_TEXT = 200;
  const LEFT_OUT = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE"]);
  const VOID = new Set(["AREA", "BASE", "BR", "COL", "EMBED", "HR", "IMG", "INPUT", "LINK", "META", "SOURCE", "TRACK", "WBR"]);

  // A form's inputs stand in for its own properties (an input named "children"), so those are read through the prototype.
  const getter = (owner, name) => {
    const { get } = Object.getOwnPropertyDescriptor(owner.prototype, name);
    return (el) => get.call(el);
  };
  const childrenOf = (el) => Array.from(childElements(el));
  const childElements = getter(Element, "children");
  const parentOf = getter(Node, "parentElement");
  const nodesOf = getter(Node, "childNodes");
  const tagOf = getter(Element, "tagName");
  const attributesOf = getter(Element, "attributes");
  const textOf = getter(HTMLElement, "innerText");
  const contains = (el, other) => Node.prototype.contains.call(el, other);
  const isShown = (el) => Element.prototype.getClientRects.call(el).length > 0;
  const clean = (text) => String(text || "").replace(/\s+/g, " ").trim();

  /** The deepest shown elements whose whole text is `value`. */
  function elementsWithText(value, readText) {
    const found = [];
    const open = [document.body];
    for (const el of open) {
      const inner = childrenOf(el).filter((child) => readText(child).includes(value));
      open.push(...inner);
      const isDeepest = readText(el) === value && !inner.some((child) => readText(child) === value);
      if (isDeepest && isShown(el)) found.push(el);
    }
    return found;
  }

  const elementsWithAttribute = (name, value) =>
    Array.from(document.querySelectorAll(`[${CSS.escape(name)}]`)).filter((el) => Element.prototype.getAttribute.call(el, name) === value);

  const elementsWith = ({ attribute, value }, readText) =>
    attribute ? elementsWithAttribute(attribute, value) : elementsWithText(clean(value), readText);

  /** The elements with the tag of a marked entry that hold all of its values, and hold no smaller such element. */
  function findEntries(values, tag, readText) {
    const [holders, ...others] = values.map((value) => elementsWith(value, readText)).sort((a, b) => a.length - b.length);
    const holdsAll = (el) => others.every((group) => group.some((holder) => contains(el, holder)));
    const found = new Set();
    for (const holder of holders || []) {
      let el = holder;
      while (el && !(tagOf(el).toLowerCase() === tag && holdsAll(el))) el = parentOf(el);
      if (el) found.add(el);
    }
    const all = Array.from(found);
    return all.filter((el) => !all.some((other) => other !== el && contains(el, other))).slice(0, MAX_CANDIDATES);
  }

  /** The element itself and those around it with the same tag, innermost first: an entry can hold elements of its own tag. */
  function withOuter(el, tag) {
    const found = [];
    for (let cur = el; cur; cur = parentOf(cur)) if (tagOf(cur).toLowerCase() === tag) found.push(cur);
    return found;
  }

  /** The recorder marks two entries that stand side by side, so only such a pair counts. */
  function findPair(first, second, tag) {
    const seconds = second.flatMap((el) => withOuter(el, tag));
    for (const a of first.flatMap((el) => withOuter(el, tag))) {
      const b = seconds.find((el) => el !== a && parentOf(el) === parentOf(a));
      if (b) return [a, b];
    }
    return null;
  }

  function findMarked({ tag, entries }, readText) {
    const [first, second] = entries.map((values) => findEntries(values, tag, readText));
    if (first && second) return findPair(first, second, tag);
    return first && first.length ? [first[0]] : null;
  }

  const shorten = (text) => (text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}… (${text.length - MAX_TEXT} more characters left out)` : text);
  const escape = (text) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

  function openingTag(el) {
    const attributes = Array.from(attributesOf(el)).map((a) => ` ${a.name}="${escape(shorten(clean(a.value))).replace(/"/g, "&quot;")}"`);
    return `<${tagOf(el).toLowerCase()}${attributes.join("")}>`;
  }

  function markupOf(node) {
    if (node.nodeType === Node.TEXT_NODE) return escape(shorten(node.data.replace(/\s+/g, " ")));
    if (node.nodeType !== Node.ELEMENT_NODE) return "";
    const tag = tagOf(node);
    if (LEFT_OUT.has(tag)) return `<!-- ${tag.toLowerCase()} left out -->`;
    if (VOID.has(tag)) return openingTag(node);
    return `${openingTag(node)}${Array.from(nodesOf(node)).map(markupOf).join("")}</${tag.toLowerCase()}>`;
  }

  function cutMarkup(el, limit) {
    const markup = markupOf(el);
    return markup.length > limit ? `${markup.slice(0, limit)}… (cut here: ${markup.length - limit} more characters left out)` : markup;
  }

  /** The opening tags of everything around an element, outermost first, each with its place among its siblings. */
  function around(el) {
    const lines = [];
    for (let cur = parentOf(el); cur; cur = parentOf(cur)) {
      const siblings = parentOf(cur) ? childrenOf(parentOf(cur)) : [cur];
      lines.unshift({ tag: openingTag(cur), place: siblings.indexOf(cur) + 1, of: siblings.length });
    }
    return lines;
  }

  /** A few of `all`, spread from the first to the last. */
  function spread(all, count) {
    if (all.length <= count) return all;
    return Array.from({ length: count }, (_, i) => all[Math.round((i * (all.length - 1)) / (count - 1))]);
  }

  function describeList(marked, limit) {
    const alike = childrenOf(parentOf(marked[0])).filter((el) => tagOf(el) === tagOf(marked[0]));
    const others = spread(alike.filter((el) => !marked.includes(el)), OTHER_ENTRIES);
    const describe = (el) => ({ place: alike.indexOf(el) + 1, markup: cutMarkup(el, limit) });
    return { around: around(marked[0]), count: alike.length, marked: marked.map(describe), others: others.map(describe) };
  }

  function describeField(field, limit, readText) {
    const elements = elementsWith(field, readText).slice(0, MAX_FIELD_ELEMENTS);
    return { name: field.name, elements: elements.map((el) => ({ around: around(el), markup: cutMarkup(el, limit) })) };
  }

  /** `list`: the tag and marked values of its entries, or null. `fields`: the marked Fields outside the List. */
  function read({ list, fields, limit }) {
    if (!document.body) return null;
    const texts = new Map();
    const readText = (el) => {
      if (!texts.has(el)) texts.set(el, clean(el instanceof HTMLElement ? textOf(el) : el.textContent));
      return texts.get(el);
    };
    const marked = list && findMarked(list, readText);
    const found = fields.map((field) => describeField(field, limit, readText));
    const isMissing = list ? !marked : !found.some((field) => field.elements.length);
    return isMissing ? null : { list: marked ? describeList(marked, limit) : null, fields: found };
  }

  return { read };
})()
