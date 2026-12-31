/**
 * Where on a page an entry stands, and where in an entry a value is read from: the elements that lead there, each with its
 * place among its siblings. Two paths are compared by that structure alone, so it holds for a table as for any other List.
 */
import type { ElementHandle, Locator } from "playwright";

/** One element on the way, seen among its siblings (the elements with the same parent). */
export interface PathStep {
  tag: string;
  /** Its class attribute; empty without one. */
  className: string;
  /** No sibling has the same class. */
  hasOwnClass: boolean;
  /** The classes of its siblings, without its own. */
  otherClasses: string[];
  /** Its place among the siblings with its tag, from 1, and how many of them there are, itself included. */
  place: number;
  of: number;
  /** There is nothing beside it, not even text: it only wraps what is inside. */
  isAlone: boolean;
}

export interface EntryPaths {
  /** From the page to the entry. */
  entry: PathStep[];
  /** From the entry to where each Field was read. Null: outside the entry. A Field that found no element is not in it. */
  fields: Map<string, PathStep[] | null>;
}

/** The path from `root`, or from the page without one, to the element. Null when it is not inside `root`. */
export function readPath(element: Locator, root: ElementHandle<Element> | null): Promise<PathStep[] | null> {
  // Runs in the page: it names no function of its own, because `npm start` (tsx) would wrap one in an `__name` helper
  // the page does not have (see packages/cli/test/app-runtime.test.ts). A website could change what it answers, but it
  // decides on its markup anyway: the paths are only compared, never shown or run.
  return element.evaluate((target: Element, from: Element | null) => {
    const path = [];
    let current = target;
    while (current !== from) {
      const parent = current.parentNode;
      if (!(parent instanceof Element || parent instanceof ShadowRoot)) return from ? null : path;
      const tag = current.tagName;
      const className = (current.getAttribute("class") ?? "").trim();
      const siblings = [...parent.children];
      const alike = siblings.filter((el) => el.tagName === tag);
      const classes = siblings.map((el) => (el.getAttribute("class") ?? "").trim());
      const hasText = [...parent.childNodes].some((node) => node instanceof Text && node.data.trim() !== "");
      path.unshift({
        tag,
        className,
        hasOwnClass: className !== "" && classes.filter((other) => other === className).length === 1,
        // Limited, because a long List may give each entry a class of its own.
        otherClasses: [...new Set(classes)].filter((other) => other !== "" && other !== className).slice(0, 100),
        place: alike.indexOf(current) + 1,
        of: alike.length,
        isAlone: siblings.length === 1 && !hasText,
      });
      current = parent instanceof ShadowRoot ? parent.host : parent;
    }
    return path;
  }, root);
}

/** What the classes say: the same element of both structures, another one, or (undefined) nothing. */
function isSameByClass(a: PathStep, b: PathStep): boolean | undefined {
  if (a.className && a.className === b.className) return a.hasOwnClass && b.hasOwnClass ? true : undefined;
  return a.otherClasses.includes(b.className) || b.otherClasses.includes(a.className) ? false : undefined;
}

/** The same for the order of the elements with one tag. It says nothing when there is one more or fewer of them. */
const isSameByPlace = (a: PathStep, b: PathStep): boolean | undefined =>
  a.tag === b.tag && a.of === b.of ? a.place === b.place : undefined;

/** Everything there is to tell by agrees. With nothing to tell by they do not count as the same: then a person can be asked. */
function isSameStep(a: PathStep, b: PathStep): boolean {
  const evidence = [isSameByClass(a, b), isSameByPlace(a, b)].filter((says) => says !== undefined);
  return evidence.length > 0 && evidence.every(Boolean);
}

/** Follows both paths as far as they lead to the same part; an element that only wraps another may be on one of them only. */
function followBoth(a: readonly PathStep[], b: readonly PathStep[]): { restOfA: PathStep[]; restOfB: PathStep[] } {
  let [i, j] = [0, 0];
  for (;;) {
    const [stepA, stepB] = [a[i], b[j]];
    if (!stepA || !stepB) break;
    const isSame = (stepA.isAlone && stepB.isAlone) || isSameStep(stepA, stepB);
    if (!isSame && !stepA.isAlone && !stepB.isAlone) break;
    if (isSame || stepA.isAlone) i += 1;
    if (isSame || !stepA.isAlone) j += 1;
  }
  return { restOfA: a.slice(i), restOfB: b.slice(j) };
}

/** Whether two paths, each from its own entry, lead to the same part. */
export function isSamePart(a: readonly PathStep[], b: readonly PathStep[]): boolean {
  const { restOfA, restOfB } = followBoth(a, b);
  return [...restOfA, ...restOfB].every((step) => step.isAlone);
}

/** Whether the path from the page to an entry goes through the element that `container` leads to. */
export function isInside(entry: readonly PathStep[], container: readonly PathStep[]): boolean {
  const { restOfA, restOfB } = followBoth(entry, container);
  return restOfB.length === 0 && restOfA.length > 0;
}

/** The path to the closest element around all of these, which are on one page. */
export function pathAround(entries: readonly (readonly PathStep[])[]): PathStep[] {
  const [first = [], ...others] = entries;
  const isShared = (step: PathStep, i: number) => others.every((path) => path[i]?.tag === step.tag && path[i].place === step.place);
  const end = first.findIndex((step, i) => !isShared(step, i));
  // One entry, or the same one twice: what is around it is its parent.
  return end === -1 ? first.slice(0, -1) : first.slice(0, end);
}
