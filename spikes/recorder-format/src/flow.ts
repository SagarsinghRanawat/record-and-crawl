/**
 * Spike-only types for the Recorder-format superset. Phase 2 replaces these with Zod schemas in @webcrawler/dsl.
 *
 * A Flow is the canonical, executor-facing document. Standard steps reuse the Chrome DevTools Recorder step shapes
 * (same `type` names, same `selectors: string[][]`), optionally extended with `fingerprint` and `mode`.
 * Extension step types (forEach, paginate, extract, download, httpRequest) are new `type`s.
 */
import type { Schema } from "@puppeteer/replay";

export type Mode = "browser" | "http";

export interface Fingerprint {
  tag: string;
  text?: string;
  attributes?: Record<string, string>;
  /** Visible text of the closest stable label/heading, used for relative matching. */
  nearLabel?: string;
  bbox?: { x: number; y: number; width: number; height: number };
}

export interface StepExtensions {
  fingerprint?: Fingerprint;
  mode?: Mode;
  /** Stable id so heal patches can target a step independent of position. */
  id?: string;
}

export type StandardStep = Schema.Step & StepExtensions;

export interface FieldExtraction {
  /** Root column name or `extra_info.<key>`. */
  field: string;
  selectors: Schema.Selector[];
  fingerprint?: Fingerprint;
  attribute?: string;
}

export type ExtensionStep =
  | (StepExtensions & { type: "forEach"; itemSelectors: Schema.Selector[]; as: string; steps: FlowStep[] })
  | (StepExtensions & {
      type: "paginate";
      strategy: "nextButton" | "pageNumbers" | "infiniteScroll" | "loadMore";
      selectors?: Schema.Selector[];
      maxPages?: number;
      steps: FlowStep[];
    })
  | (StepExtensions & { type: "extract"; scope?: string; fields: FieldExtraction[] })
  | (StepExtensions & { type: "download"; urlFrom: string; field: string })
  | (StepExtensions & {
      type: "httpRequest";
      method: "GET" | "POST";
      url: string;
      body?: unknown;
      itemsPath: string;
      mapping: Record<string, string>;
      pagination?: { param: string; start: number; step: number; stopWhenEmpty: boolean };
    });

export type FlowStep = StandardStep | ExtensionStep;

export interface Flow {
  /** Recorder fields, kept so a Flow can be exported back to DevTools. */
  title: string;
  timeout?: number;
  selectorAttribute?: string;
  /** Superset metadata. */
  flowFormat: "webcrawler.flow/v0";
  flowId: string;
  version: number;
  steps: FlowStep[];
}

export const EXTENSION_TYPES = ["forEach", "paginate", "extract", "download", "httpRequest"] as const;
export type ExtensionType = (typeof EXTENSION_TYPES)[number];

export function isExtensionStep(step: FlowStep): step is ExtensionStep {
  return (EXTENSION_TYPES as readonly string[]).includes(step.type);
}
