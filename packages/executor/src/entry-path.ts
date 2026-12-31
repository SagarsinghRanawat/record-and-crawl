/**
 * Where on a page an entry stands, and where in an entry a value is read from: the elements that lead there, each with its
 * place among its siblings. Two paths are compared by that structure alone, so it holds for a table as for any other List.
 */
import type { ElementHandle, Locator } from "playwright";
import { z } from "zod";

/** One element on the way, seen among its siblings (the elements with the same parent). */
const PathStep = z.object({
  tag: z.string(),
  /** Its class attribute; empty without one. */
  className: z.string(),
  /** No sibling has the same class. */
  hasOwnClass: z.boolean(),
  /** The classes of its siblings, without its own. */
  otherClasses: z.array(z.string()),
  /** Its place among the siblings with its tag, from 1, and how many of them there are, itself included. */
  place: z.int().min(1),
  of: z.int().min(1),
  /** There is nothing beside it, not even text: it only wraps what is inside. */
  isAlone: z.boolean(),
});
export type PathStep = z.infer<typeof PathStep>;
const Path = z.array(PathStep).nullable();

export interface EntryPaths {
  /** From the page to the entry. */
  entry: PathStep[];
  /** From the entry to where each Field was read. Null: outside the entry. A Field that found no element is not in it. */
  fields: Map<string, PathStep[] | null>;
}

/** The path from `root`, or from the page without one, to the element. Null when it is not inside `root`. */
export async function readPath(element: Locator, root: ElementHandle<Element> | null): Promise<PathStep[] | null> {
  // Runs in the page: it names no function of its own, because `npm start` (tsx) would wrap one in an `__name` helper
  // the page does not have (see packages/cli/test/app-runtime.test.ts). A website could change what it answers, but it
  // decides on its markup anyway: the paths are only compared, never shown or run.
  const answer: unknown = await element.evaluate((target: Element, from: Element | null) => {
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
  const read = Path.safeParse(answer);
  if (!read.success) throw new Error("the page did not say where an element stands: a script of its own may have changed the answer", { cause: read.error });
  return read.data;
}

/** What the classes say: the same element of both structures, another one, or (undefined) nothing. */
function isSameByClass(a: PathStep, b: PathStep): boolean | undefined {
  if (a.className && a.className === b.className) return a.hasOwnClass && b.hasOwnClass ? true : undefined;
  return a.otherClasses.includes(b.className) || b.otherClasses.includes(a.className) ? false : undefined;
}

/** The same for the order of the elements with one tag. It says nothing when one path has more of them than the other. */
const isSameByPlace = (a: PathStep, b: PathStep): boolean | undefined =>
  a.tag === b.tag && a.of === b.of ? a.place === b.place : undefined;

/**
 * A class tells more than the place, which an optional element shifts. With nothing to tell by they do not count as the
 * same: then the agent is asked. Nor does the place tell an element that only wraps others from one with something beside
 * it, unless both paths end there.
 */
function isSameStep(a: PathStep, b: PathStep, areLast: boolean): boolean {
  const isPlaceClear = areLast || a.isAlone === b.isAlone;
  return isSameByClass(a, b) ?? (isPlaceClear && isSameByPlace(a, b) === true);
}

/**
 * How many steps of `path` lead to the same part as all of `other`: none, one or several numbers, because an element that
 * only wraps another may be on one of the two only. Every way to pair the steps is followed, since such an element on one
 * path can look like the one inside it on the other.
 */
function stepsToSamePart(path: readonly PathStep[], other: readonly PathStep[]): number[] {
  const all = [0, ...path.map((_step, i) => i + 1)];
  let reached = all.map((count) => path.slice(0, count).every((step) => step.isAlone));
  for (const [i, step] of other.entries()) {
    const isLast = i === other.length - 1;
    const next: boolean[] = [];
    for (const count of all) {
      const last = path[count - 1];
      const isPaired = !!last && !!reached[count - 1] && isSameStep(last, step, isLast && count === path.length);
      next.push(isPaired || (step.isAlone && !!reached[count]) || (!!last?.isAlone && !!next[count - 1]));
    }
    reached = next;
  }
  return all.filter((count) => reached[count]);
}

/** Whether two paths, each from its own entry, lead to the same part. */
export const isSamePart = (a: readonly PathStep[], b: readonly PathStep[]): boolean => stepsToSamePart(a, b).includes(a.length);

/** Whether the path from the page to an entry goes through the element that `container` leads to. */
export const isInside = (entry: readonly PathStep[], container: readonly PathStep[]): boolean =>
  stepsToSamePart(entry, container).some((count) => count < entry.length);

/** The path to the closest element around all of these, which are on one page. */
export function pathAround(entries: readonly (readonly PathStep[])[]): PathStep[] {
  const [first = [], ...others] = entries;
  const isShared = (step: PathStep, i: number) => others.every((path) => path[i]?.tag === step.tag && path[i].place === step.place);
  const end = first.findIndex((step, i) => !isShared(step, i));
  // One entry, or the same one twice: what is around it is its parent.
  return end === -1 ? first.slice(0, -1) : first.slice(0, end);
}
