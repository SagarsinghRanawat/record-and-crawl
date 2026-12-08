/**
 * Reading a request identity typed by a person: a User-Agent line and "Name: value" header lines.
 * Checks the same rules as the Workflow validator, so a form can say what is wrong before anything is recorded.
 */
import { FORBIDDEN_REQUEST_HEADERS } from "./constants.js";
import { HeaderName, RequestIdentity } from "./schema.js";

export type ParsedIdentity = { ok: true; identity: RequestIdentity | undefined } | { ok: false; error: string };

/** `headerLines`: one "Name: value" per line; blank lines are ignored. Empty input gives no identity. */
export function parseRequestIdentity(userAgent: string, headerLines: string): ParsedIdentity {
  const identity: RequestIdentity = {};
  const ua = userAgent.trim();
  if (ua) identity.userAgent = ua;
  const headers: Record<string, string> = {};
  for (const raw of headerLines.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const colon = line.indexOf(":");
    if (colon <= 0) return { ok: false, error: `“${line.slice(0, 40)}” is not a header: write it as Name: value.` };
    const name = line.slice(0, colon).trim();
    const value = line.slice(colon + 1).trim();
    if (!HeaderName.safeParse(name).success) return { ok: false, error: `“${name.slice(0, 40)}” is not a valid header name.` };
    const lower = name.toLowerCase();
    if (lower === "user-agent") return { ok: false, error: "Put the User-Agent in its own box, not in the headers." };
    if ((FORBIDDEN_REQUEST_HEADERS as readonly string[]).includes(lower)) {
      return { ok: false, error: `${name} cannot be saved in a recording: recordings are shared, so they hold no passwords, tokens or cookies.` };
    }
    if (Object.keys(headers).some((h) => h.toLowerCase() === lower)) return { ok: false, error: `${name} is given twice.` };
    headers[name] = value;
  }
  if (Object.keys(headers).length) identity.headers = headers;
  const checked = RequestIdentity.safeParse(identity);
  if (!checked.success) return { ok: false, error: `The request identity is not valid: ${checked.error.issues[0]?.message ?? "unknown problem"}.` };
  return { ok: true, identity: identity.userAgent || identity.headers ? checked.data : undefined };
}
