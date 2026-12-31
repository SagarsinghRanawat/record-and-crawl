/**
 * What stands out when every entry a Replay read is held against the marked ones. It says nothing about right or wrong: a
 * website may leave a Field blank, so whoever chose the selectors has to say that it is meant.
 */
import { isInside, isSamePart, pathAround, type EntryPaths } from "./entry-path.js";
import type { ItemValues } from "./replay.js";

/** `count` of the `of` entries that were read. */
export type EntryFinding =
  | { kind: "empty-field"; field: string; count: number; of: number }
  /** The Field was read from another part of the entry than in the marked ones. */
  | { kind: "other-part"; field: string; count: number; of: number }
  /** The entries lie outside the part of the page that holds the marked ones. */
  | { kind: "outside-list"; count: number; of: number };

/** One entry of the List: the Item read from it, and where. */
export interface ReadEntry {
  item: ItemValues;
  paths: EntryPaths;
}

/** Some entries lack a value on most websites, so only a Field that most of them lack is worth a question. */
export const isWorthAsking = (finding: EntryFinding): boolean => finding.kind !== "empty-field" || finding.count > finding.of / 2;

const isEmpty = (value: string | null | undefined): boolean => !value?.trim();

/** Whether the entry's Field was read from a part that it was not read from in any marked entry. */
function isReadElsewhere(field: string, { paths }: ReadEntry, marked: readonly ReadEntry[]): boolean {
  const path = paths.fields.get(field);
  if (path === undefined) return false;
  return path === null || !marked.some((entry) => {
    const markedPath = entry.paths.fields.get(field);
    return !!markedPath && isSamePart(path, markedPath);
  });
}

const depthAround = (entries: readonly ReadEntry[]): number => pathAround(entries.map(({ paths }) => paths.entry)).length;

const deepestOf = (groups: ReadEntry[][]): ReadEntry[] =>
  groups.reduce((best, group) => (depthAround(group) > depthAround(best) ? group : best), groups[0] ?? []);

/**
 * One entry for each marked one. A page may show some of them twice, such as the newest in a box of its own: the marked ones
 * are those that are closest together.
 */
function closestTogether(candidates: readonly ReadEntry[][]): ReadEntry[] {
  const [first = [], ...others] = candidates;
  const groups = first.map((entry) => [
    entry,
    ...others.flatMap((sameValues) => deepestOf(sameValues.map((other) => [entry, other])).slice(1)),
  ]);
  return deepestOf(groups);
}

/** Everything found in at least one entry. `candidates`: for each marked entry, the entries that hold its values. */
export function findInEntries(entries: readonly ReadEntry[], candidates: readonly ReadEntry[][]): EntryFinding[] {
  const marked = closestTogether(candidates);
  const of = entries.length;
  const countOf = (isFound: (entry: ReadEntry) => boolean) => entries.filter(isFound).length;
  const fields = [...new Set(entries.flatMap(({ item }) => Object.keys(item)))];
  const list = pathAround(marked.map(({ paths }) => paths.entry));
  const findings: EntryFinding[] = [
    ...fields.flatMap((field): EntryFinding[] => [
      { kind: "empty-field", field, count: countOf(({ item }) => isEmpty(item[field])), of },
      { kind: "other-part", field, count: countOf((entry) => isReadElsewhere(field, entry, marked)), of },
    ]),
    { kind: "outside-list", count: countOf(({ paths }) => !isInside(paths.entry, list)), of },
  ];
  return findings.filter((finding) => finding.count > 0);
}
