/**
 * Adapter between the canonical Flow and plain Chrome DevTools Recorder JSON.
 *
 * import: Recorder JSON → Flow (validated by @puppeteer/replay's parser).
 * export: Flow → Recorder JSON that DevTools/@puppeteer/replay accept. Extension steps are wrapped as
 *   `customStep { name: "webcrawler.<type>", parameters: <step> }`, and standard-step extensions
 *   (fingerprint/mode/id) travel in a trailing `customStep "webcrawler.meta"`, because the replay parser drops
 *   unknown fields on standard steps.
 * Round trip Flow → Recorder → Flow is lossless.
 */
import { parse, parseStep, StepType, type Schema } from "@puppeteer/replay";
import { isExtensionStep, type ExtensionStep, type Flow, type FlowStep, type StandardStep, type StepExtensions } from "./flow.js";

const PREFIX = "webcrawler.";
const META = `${PREFIX}meta`;

type Ext = keyof StepExtensions;
const EXT_KEYS: Ext[] = ["fingerprint", "mode", "id"];

function splitExtensions(step: StandardStep): { base: Schema.Step; ext: StepExtensions | undefined } {
  const base: Record<string, unknown> = { ...step };
  const ext: Record<string, unknown> = {};
  for (const k of EXT_KEYS) {
    if (k in base) {
      ext[k] = base[k];
      delete base[k];
    }
  }
  return { base: base as unknown as Schema.Step, ext: Object.keys(ext).length ? (ext as StepExtensions) : undefined };
}

function exportSteps(steps: FlowStep[]): Schema.Step[] {
  const out: Schema.Step[] = [];
  const meta: Record<number, StepExtensions> = {};
  for (const step of steps) {
    if (isExtensionStep(step)) {
      out.push({ type: StepType.CustomStep, name: `${PREFIX}${step.type}`, parameters: exportExtension(step) });
      continue;
    }
    const { base, ext } = splitExtensions(step);
    if (ext) meta[out.length] = ext;
    out.push(base);
  }
  if (Object.keys(meta).length) {
    out.push({ type: StepType.CustomStep, name: META, parameters: { byIndex: meta } });
  }
  return out;
}

function exportExtension(step: ExtensionStep): unknown {
  if ("steps" in step) return { ...step, steps: exportSteps(step.steps) };
  return step;
}

export function exportToRecorder(flow: Flow): Schema.UserFlow {
  const { flowFormat, flowId, version, steps, ...recorderFields } = flow;
  return {
    ...recorderFields,
    // Flow identity rides along as a leading customStep; DevTools shows it but cannot replay it.
    steps: [
      { type: StepType.CustomStep, name: `${PREFIX}flow`, parameters: { flowFormat, flowId, version } },
      ...exportSteps(steps),
    ],
  };
}

function importSteps(steps: Schema.Step[]): FlowStep[] {
  const out: FlowStep[] = [];
  let meta: Record<string, StepExtensions> = {};
  for (const raw of steps) {
    const step = parseStep(raw);
    if (step.type === StepType.CustomStep && step.name === META) {
      meta = (step.parameters as { byIndex: Record<string, StepExtensions> }).byIndex;
      continue;
    }
    if (step.type === StepType.CustomStep && step.name.startsWith(PREFIX)) {
      const ext = step.parameters as ExtensionStep;
      out.push("steps" in ext ? ({ ...ext, steps: importSteps(ext.steps as unknown as Schema.Step[]) } as ExtensionStep) : ext);
      continue;
    }
    out.push(step);
  }
  for (const [idx, ext] of Object.entries(meta)) {
    const target = out[Number(idx)];
    if (target) Object.assign(target, ext);
  }
  return out;
}

export interface ImportOptions {
  flowId: string;
  version?: number;
}

/** Accepts either a plain DevTools recording or one previously produced by exportToRecorder. */
export function importFromRecorder(json: unknown, opts: ImportOptions): Flow {
  const parsed = parse(json);
  const [first, ...rest] = parsed.steps;
  let identity = { flowId: opts.flowId, version: opts.version ?? 1 };
  let steps = parsed.steps;
  if (first?.type === StepType.CustomStep && first.name === `${PREFIX}flow`) {
    const p = first.parameters as { flowId: string; version: number };
    identity = { flowId: p.flowId, version: p.version };
    steps = rest;
  }
  return {
    title: parsed.title,
    ...(parsed.timeout !== undefined ? { timeout: parsed.timeout } : {}),
    ...(parsed.selectorAttribute !== undefined ? { selectorAttribute: parsed.selectorAttribute } : {}),
    flowFormat: "webcrawler.flow/v0",
    ...identity,
    steps: importSteps(steps),
  };
}
