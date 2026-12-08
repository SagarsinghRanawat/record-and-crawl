/**
 * The one channel from the in-page toolbar to the recorder. The website being recorded runs in the same page, so
 * every message is signed with the Recording's token (which only the toolbar's closure holds) and checked against
 * its format. Anything else is dropped before it reaches the Recording.
 */
import { randomBytes } from "node:crypto";
import { FieldName } from "@webcrawler/dsl";
import { z } from "zod";
import { FieldAnnotation, ListAnnotation, NextPageAnnotation, RecordedStep } from "@webcrawler/recordings";

/** Name of the page function the toolbar calls. The toolbar keeps its own reference and removes it from the page. */
export const CHANNEL_BINDING = "__wcChannel";

/** A fresh secret for one Recording. */
export const newChannelToken = (): string => randomBytes(24).toString("base64url");

/** A click offset the page made unreadable (NaN, a string) becomes 0 rather than losing the action. */
const offset = z.unknown().transform((v) => (typeof v === "number" && Number.isFinite(v) ? v : 0));

const ActionPayload = z.object({
  step: z.preprocess(
    (s) => (s && typeof s === "object" && (s as { type?: unknown }).type === "click" ? { ...s, offsetX: offset.parse((s as { offsetX?: unknown }).offsetX), offsetY: offset.parse((s as { offsetY?: unknown }).offsetY) } : s),
    RecordedStep,
  ),
  url: z.string(),
  label: z.string().optional(),
  dom: z.string().optional(),
});

const MarkPayload = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("list"), value: ListAnnotation, meta: z.object({ sameItem: z.boolean().optional() }).optional() }),
  z.object({ kind: z.literal("field"), value: FieldAnnotation }),
  z.object({ kind: z.literal("nextPage"), value: NextPageAnnotation }),
  /** "" means all values (custom schema). */
  z.object({ kind: z.literal("dedupeKey"), value: z.union([z.literal(""), FieldName]), explicit: z.boolean().optional() }),
]);

const Empty = z.object({}).optional();

const messageSchema = (token: string) =>
  z.discriminatedUnion("kind", [
    z.object({ token: z.literal(token), kind: z.literal("action"), payload: ActionPayload }),
    z.object({ token: z.literal(token), kind: z.literal("mark"), payload: MarkPayload }),
    z.object({ token: z.literal(token), kind: z.literal("state"), payload: Empty }),
    z.object({ token: z.literal(token), kind: z.literal("finish"), payload: Empty }),
    z.object({ token: z.literal(token), kind: z.literal("stop"), payload: Empty }),
    z.object({ token: z.literal(token), kind: z.literal("coach"), payload: z.object({ button: z.string() }) }),
  ]);

export type PageMessage = z.infer<ReturnType<typeof messageSchema>>;
export type MarkPayload = z.infer<typeof MarkPayload>;

/**
 * Largest message the channel takes, not counting an action's page snapshot (`payload.dom`): that one is kept or
 * skipped by the snapshot limits (WEBCRAWLER_SNAPSHOT_MAX_MB), so a large page still records its action.
 */
export const MESSAGE_MAX_BYTES = 1024 * 1024;

function sizeWithoutSnapshot(raw: unknown): number {
  const msg = raw as { kind?: unknown; payload?: unknown } | null;
  if (msg && typeof msg === "object" && msg.kind === "action" && msg.payload && typeof msg.payload === "object") {
    const payload = { ...(msg.payload as Record<string, unknown>) };
    delete payload.dom;
    raw = { ...msg, payload };
  }
  try {
    const json = JSON.stringify(raw);
    return json === undefined ? 0 : Buffer.byteLength(json);
  } catch {
    return Infinity; // not something the toolbar sends
  }
}

/** Returns a checker for one Recording's token: a valid message, or undefined for anything else. */
export function channelReader(token: string): (raw: unknown) => PageMessage | undefined {
  const schema = messageSchema(token);
  return (raw) => {
    if (sizeWithoutSnapshot(raw) > MESSAGE_MAX_BYTES) return undefined;
    const parsed = schema.safeParse(raw);
    return parsed.success ? parsed.data : undefined;
  };
}
