/**
 * The Recording format: everything captured in one Recording (actions, marks, the marked values, metadata). It is
 * saved as bundle.json in its Recording folder; folder.ts knows the rest of the folder's layout.
 */
import { FieldName, Fingerprint, RequestIdentity, Selectors, FIELD_SCHEMAS } from "@webcrawler/dsl";
import { z } from "zod";

/** The on-disk format tag. It keeps its old name so existing Recording folders still open. */
export const RECORDING_FORMAT = "webcrawler.bundle/v1" as const;

/** A recorded action in Recorder step shape, without the `id` the compiler assigns later. */
export const RecordedStep = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("navigate"),
    url: z.string(),
    assertedEvents: z.array(z.object({ type: z.literal("navigation"), url: z.string().optional(), title: z.string().optional() })).optional(),
  }),
  z.object({
    type: z.literal("click"),
    selectors: Selectors,
    fingerprint: Fingerprint,
    offsetX: z.number(),
    offsetY: z.number(),
    /** False when the clicked element is not a link, button, form control or other clickable thing (a stray click). */
    interactive: z.boolean().optional(),
    /** True when the clicked element sat inside a dialog (`<dialog>`, role dialog or alertdialog, or aria-modal). */
    inDialog: z.boolean().optional(),
    assertedEvents: z.array(z.object({ type: z.literal("navigation"), url: z.string().optional(), title: z.string().optional() })).optional(),
  }),
  /** The pointer rested here and that showed what the next click needed (a menu that opens on hover). */
  z.object({ type: z.literal("hover"), selectors: Selectors, fingerprint: Fingerprint }),
  z.object({ type: z.literal("change"), selectors: Selectors, fingerprint: Fingerprint, value: z.string() }),
  z.object({ type: z.literal("keyDown"), key: z.string() }),
  z.object({ type: z.literal("keyUp"), key: z.string() }),
]);
export type RecordedStep = z.infer<typeof RecordedStep>;

export const RecordedAction = z.object({
  /** 1-based, matches snapshot/screenshot file names. */
  seq: z.int().min(1),
  at: z.number(),
  url: z.string(),
  /** Visible text of the target, for humans and LLM prompts. */
  label: z.string().optional(),
  step: RecordedStep,
  snapshot: z.string().optional(),
  screenshot: z.string().optional(),
  /** For the person reading the Recording, e.g. why the page snapshot was skipped. */
  note: z.string().optional(),
});
export type RecordedAction = z.infer<typeof RecordedAction>;

const MarkedElement = z.object({ selectors: Selectors, fingerprint: Fingerprint });

export const ListAnnotation = z.object({
  itemSelectors: Selectors,
  count: z.int(),
  items: z.array(MarkedElement).length(2),
  pageUrl: z.string(),
  at: z.number(),
});

export const FieldAnnotation = z.object({
  id: z.string(),
  field: FieldName,
  attribute: z.string().optional(),
  selectors: Selectors,
  fingerprint: Fingerprint,
  rawValue: z.string().nullable(),
  inItem: z.boolean(),
  itemIndex: z.int().min(0).max(1).optional(),
  /** Selectors relative to the list item. Empty = the item element itself. */
  relativeSelectors: z.array(z.array(z.string())).optional(),
  /** The value in the other marked entry. Null: it has none. Absent: not known. */
  otherItemRawValue: z.string().nullable().optional(),
  /** Custom schema: download this link as a file. */
  file: z.boolean().optional(),
  at: z.number(),
});
export type FieldAnnotation = z.infer<typeof FieldAnnotation>;

export const NextPageAnnotation = z.object({
  selectors: Selectors,
  fingerprint: Fingerprint,
  text: z.string().optional(),
  /** Address the control leads to. Absent when only the page's own script knows, and in Recordings from before it. */
  leadsTo: z.string().optional(),
  at: z.number(),
});

export const Annotations = z.object({
  /** Field schema of the Recording (ADR 0002). Recordings from before it are filings. */
  schema: z.enum(FIELD_SCHEMAS).default("filings"),
  list: ListAnnotation.nullable(),
  fields: z.array(FieldAnnotation),
  nextPage: NextPageAnnotation.nullable(),
  dedupeKey: FieldName.nullable(),
});
export type Annotations = z.infer<typeof Annotations>;

export const Recording = z.object({
  bundleFormat: z.literal(RECORDING_FORMAT),
  createdAt: z.string(),
  startUrl: z.string(),
  finalUrl: z.string(),
  title: z.string(),
  viewport: z.object({ width: z.int(), height: z.int() }),
  browser: z.object({ name: z.string(), version: z.string() }),
  selectorAttribute: z.string().optional(),
  /** How the browser identified itself while recording; the Workflow keeps it for every Replay. */
  request: RequestIdentity.optional(),
  actions: z.array(RecordedAction),
  annotations: Annotations,
  /** Raw (untransformed) field values of the marked list items, item 1 first. */
  golden: z.array(z.record(z.string(), z.string().nullable())),
  files: z.object({ har: z.string(), trace: z.string().optional() }),
  status: z.enum(["finished", "aborted"]),
});
export type Recording = z.infer<typeof Recording>;
