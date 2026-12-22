/**
 * Marks an agent makes, by naming elements instead of clicking the toolbar. The toolbar makes them with the code it uses
 * for a person's clicks; before one is kept, it is checked here against what is on the page. A person sees what they
 * click; an agent can be led to an element nobody can see, so each must exist, be visible and hold the marked value.
 */
import { assertNever } from "@webcrawler/dsl";
import { z } from "zod";
import type { MarkEvent } from "./session.js";

/** `target`: a CSS selector that matches exactly one element on the page. */
export type AgentMark =
  /** The same value in two different entries of the List. */
  | { kind: "list"; targets: readonly [string, string] }
  /** `read`: "text" or an attribute's name. Default, as in the toolbar: a link's address, a <time>'s date, else the text. */
  | { kind: "field"; target: string; field: string; read?: string; file?: boolean }
  | { kind: "nextPage"; target: string };

export type AgentMarkResult =
  | {
      ok: true;
      /** Entries the List matches. */
      count?: number;
      /** A Field's value in each marked entry, or the one value outside the List. Null: nothing found there. */
      values?: (string | null)[];
      /** Next-page control: the address it leads to; null when only the page's own script knows. */
      leadsTo?: string | null;
    }
  | { ok: false; reason: string };

/** What the toolbar's `inspect` finds. The elements' contents are the website's, so they are checked like any outside data. */
const Inspected = z.union([z.object({ problem: z.string() }), z.object({ value: z.string().nullable(), leadsTo: z.string().nullable() })]);

interface MarkCheck {
  request: AgentMark;
  inspect: (look: { selector: string; attribute?: string }) => Promise<unknown>;
}

/** The website an address is on: its host, where "www." makes no difference. */
export const websiteOf = (address: string): string => new URL(address).host.replace(/^www\./, "");

export function toToolbarRequest(request: AgentMark): Record<string, unknown> {
  if (request.kind === "list") return { kind: request.kind, targets: request.targets };
  if (request.kind === "nextPage") return { kind: request.kind, targets: [request.target] };
  const { kind, target, field, read, file } = request;
  return { kind, targets: [target], field, file, attribute: read === "text" ? "" : read };
}

/** Reads the marked elements again and compares them with the mark the toolbar made. */
export async function checkAgentMark(mark: MarkEvent, check: MarkCheck): Promise<AgentMarkResult> {
  const { request } = check;
  const attribute = mark.kind === "field" ? mark.value.attribute : undefined;
  for (const selector of request.kind === "list" ? request.targets : [request.target]) {
    const seen = Inspected.parse(await check.inspect(attribute ? { selector, attribute } : { selector }));
    if ("problem" in seen) return { ok: false, reason: seen.problem };
    if (mark.kind === "field" && seen.value !== mark.value.rawValue) return changed(selector);
    if (mark.kind === "nextPage" && seen.leadsTo !== (mark.value.leadsTo ?? null)) return changed(selector);
  }
  return describeMark(mark);
}

const changed = (selector: string): AgentMarkResult => ({
  ok: false,
  reason: `“${selector}” changed while it was being marked; look at the page again`,
});

function describeMark(mark: MarkEvent): AgentMarkResult {
  switch (mark.kind) {
    case "list":
      return { ok: true, count: mark.value.count };
    case "nextPage":
      return { ok: true, leadsTo: mark.value.leadsTo ?? null };
    case "dedupeKey":
      return { ok: true };
    case "field": {
      const { rawValue, otherItemRawValue = null, inItem, itemIndex } = mark.value;
      if (!inItem) return { ok: true, values: [rawValue] };
      return { ok: true, values: itemIndex === 1 ? [otherItemRawValue, rawValue] : [rawValue, otherItemRawValue] };
    }
    default:
      return assertNever(mark);
  }
}
