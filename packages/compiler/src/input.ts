/**
 * What the compiler reads from a Recording: only the parts it uses. The Recording format itself lives in the
 * recordings package, which depends on this package, so the compiler states its needs here instead of importing it.
 * A Recording read from its Recording folder always fits this shape.
 */
import type { FieldSchema, Fingerprint, RequestIdentity, Selectors } from "@webcrawler/dsl";

type Navigation = { type: "navigation"; url?: string | undefined; title?: string | undefined }[];

export type RecordedStepInput =
  | { type: "navigate"; url: string }
  | {
      type: "click";
      selectors: Selectors;
      fingerprint: Fingerprint;
      offsetX: number;
      offsetY: number;
      interactive?: boolean | undefined;
      inDialog?: boolean | undefined;
      assertedEvents?: Navigation | undefined;
    }
  | { type: "hover"; selectors: Selectors; fingerprint: Fingerprint }
  | { type: "change"; selectors: Selectors; fingerprint: Fingerprint; value: string }
  | { type: "keyDown" | "keyUp"; key: string };

export interface RecordedActionInput {
  seq: number;
  at: number;
  label?: string | undefined;
  step: RecordedStepInput;
}

export interface FieldMarkInput {
  field: string;
  attribute?: string | undefined;
  selectors: Selectors;
  relativeSelectors?: string[][] | undefined;
  inItem: boolean;
  file?: boolean | undefined;
  at: number;
}

export interface RecordingInput {
  startUrl: string;
  title: string;
  viewport: { width: number; height: number };
  selectorAttribute?: string | undefined;
  request?: RequestIdentity | undefined;
  actions: RecordedActionInput[];
  annotations: {
    schema?: FieldSchema | undefined;
    list: { itemSelectors: Selectors; items: { fingerprint: Fingerprint }[]; at: number } | null;
    fields: FieldMarkInput[];
    nextPage: { selectors: Selectors; fingerprint: Fingerprint; at: number } | null;
    dedupeKey: string | null;
  };
}
