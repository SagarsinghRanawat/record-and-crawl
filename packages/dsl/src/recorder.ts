/**
 * Converter between canonical Workflows and Chrome DevTools Recorder JSON (ADR 0001).
 *
 * Export (one strategy at a time, default: the first `ui` strategy):
 *   - a leading `customStep "webcrawler.flow"` carries Workflow metadata and the other strategies, so export → import
 *     is lossless for the whole Workflow;
 *   - each standard step is preceded by `customStep "webcrawler.step"` holding its id, mode, fingerprint and
 *     unclamped timeout. The meta step travels *next to* its step, so reordering steps in DevTools keeps them paired
 *     (the spike's index-keyed list did not);
 *   - extension steps become `customStep "webcrawler.<type>"` with the whole step as `parameters`;
 *   - timeouts above the Recorder's 30 s limit are clamped; originals are restored on import.
 * Import accepts both those exports and plain DevTools recordings (ids are generated for the latter).
 */
import { parse, StepType, type Schema } from "@puppeteer/replay";
import { WORKFLOW_FORMAT, RECORDER_MAX_TIMEOUT_MS } from "./constants.js";
import type { Workflow, WorkflowStep, Strategy } from "./schema.js";
import { parseWorkflow, type ValidationResult } from "./validate.js";

const PREFIX = "webcrawler.";
const WORKFLOW_META = `${PREFIX}flow`;
const STEP_META = `${PREFIX}step`;
const EXTENSION_TYPES = new Set(["forEach", "paginate", "extract", "download", "httpRequest"]);

export class RecorderFormatError extends Error {
  override name = "RecorderFormatError";
}

interface WorkflowMeta {
  flowFormat: string;
  flowId: string;
  version: number;
  source: Workflow["source"];
  target: Workflow["target"];
  constants?: Workflow["constants"];
  timeout?: number;
  strategy: { id: string; kind: Strategy["kind"]; index: number };
  otherStrategies: Strategy[];
}

interface StepMeta {
  id: string;
  mode?: "browser" | "http";
  fingerprint?: unknown;
  timeout?: number;
}

const clamp = (t: number | undefined) => (t === undefined ? undefined : Math.min(t, RECORDER_MAX_TIMEOUT_MS));
const dropUndefined = <T extends object>(o: T): T =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;

export function exportToRecorder(workflow: Workflow, strategyId?: string): Schema.UserFlow {
  const index = strategyIndexFor(workflow, strategyId);
  const strategy = workflow.strategies[index];
  if (!strategy) throw new RecorderFormatError(`strategy "${strategyId}" not found`);

  const meta = workflowMetaFor(workflow, strategy, index);
  const steps: Schema.Step[] = [{ type: StepType.CustomStep, name: WORKFLOW_META, parameters: meta }];
  for (const step of strategy.steps) steps.push(...recorderStepsFor(step));

  return dropUndefined({
    title: workflow.title,
    timeout: clamp(workflow.timeout),
    selectorAttribute: workflow.selectorAttribute,
    steps,
  });
}

function strategyIndexFor(workflow: Workflow, strategyId: string | undefined): number {
  if (strategyId !== undefined) return workflow.strategies.findIndex((s) => s.id === strategyId);
  return Math.max(0, workflow.strategies.findIndex((s) => s.kind === "ui"));
}

function workflowMetaFor(workflow: Workflow, strategy: Strategy, index: number): WorkflowMeta {
  return dropUndefined({
    flowFormat: workflow.flowFormat,
    flowId: workflow.flowId,
    version: workflow.version,
    source: workflow.source,
    target: workflow.target,
    constants: workflow.constants,
    timeout: workflow.timeout,
    strategy: { id: strategy.id, kind: strategy.kind, index },
    otherStrategies: workflow.strategies.filter((_, i) => i !== index),
  });
}

/** The 1 or 2 Recorder steps a Workflow step becomes: an extension step alone, or a standard step after its meta step. */
function recorderStepsFor(step: WorkflowStep): Schema.Step[] {
  if (EXTENSION_TYPES.has(step.type)) {
    return [{ type: StepType.CustomStep, name: `${PREFIX}${step.type}`, parameters: step }];
  }
  const { id, mode, fingerprint, timeout, ...rest } = step as WorkflowStep & { fingerprint?: unknown };
  const stepMeta: StepMeta = dropUndefined({
    id,
    mode,
    fingerprint,
    timeout: timeout !== undefined && timeout > RECORDER_MAX_TIMEOUT_MS ? timeout : undefined,
  });
  return [
    { type: StepType.CustomStep, name: STEP_META, parameters: stepMeta },
    dropUndefined({ ...rest, timeout: clamp(timeout) }) as unknown as Schema.Step,
  ];
}

export interface ImportDefaults {
  /** Required for plain DevTools recordings (no webcrawler.flow metadata); ignored otherwise. */
  flowId: string;
  source: Workflow["source"];
  target: Workflow["target"];
}

/**
 * Converts Recorder JSON to a Workflow and parses it structurally. Run `checkWorkflow` / `validateWorkflow` afterwards for the
 * semantic rules: a plain recording has no extract steps yet, so it is expected to fail those until annotated.
 */
export function importFromRecorder(json: unknown, defaults?: ImportDefaults): ValidationResult {
  const recording = parseRecording(json);
  const { meta, rawSteps } = splitWorkflowMeta(recording.steps);
  const newId = idGenerator(takenIds(rawSteps, meta));
  const steps = toWorkflowSteps(rawSteps, newId);

  if (meta) return workflowFromMeta(meta, recording, steps);
  if (!defaults) throw new RecorderFormatError("plain Recorder JSON needs ImportDefaults (flowId, source, target)");
  return workflowFromDefaults(defaults, recording, steps);
}

function parseRecording(json: unknown): Schema.UserFlow {
  try {
    return parse(json);
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    throw new RecorderFormatError(`not a valid Recorder recording: ${reason}`, { cause: e });
  }
}

function splitWorkflowMeta(steps: Schema.Step[]): { meta: WorkflowMeta | undefined; rawSteps: Schema.Step[] } {
  const first = steps[0];
  if (first?.type === StepType.CustomStep && first.name === WORKFLOW_META) {
    return { meta: first.parameters as WorkflowMeta, rawSteps: steps.slice(1) };
  }
  return { meta: undefined, rawSteps: steps };
}

/** Ids already taken (from step metas and extension steps, at any depth), so generated ids never collide. */
function takenIds(rawSteps: Schema.Step[], meta: WorkflowMeta | undefined): Set<string> {
  const used = new Set<string>();
  const collect = (value: unknown): void => {
    if (Array.isArray(value)) value.forEach(collect);
    else if (value && typeof value === "object") {
      const o = value as Record<string, unknown>;
      if (typeof o.id === "string") used.add(o.id);
      Object.values(o).forEach(collect);
    }
  };
  for (const s of rawSteps) if (s.type === StepType.CustomStep) collect(s.parameters);
  meta?.otherStrategies.forEach(collect);
  return used;
}

function idGenerator(used: Set<string>): (type: string) => string {
  const counters = new Map<string, number>();
  return (type) => {
    let id: string;
    do {
      const n = (counters.get(type) ?? 0) + 1;
      counters.set(type, n);
      id = `${type}-${n}`;
    } while (used.has(id));
    used.add(id);
    return id;
  };
}

function toWorkflowSteps(rawSteps: Schema.Step[], newId: (type: string) => string): WorkflowStep[] {
  const steps: WorkflowStep[] = [];
  let pending: StepMeta | undefined;
  for (const [i, raw] of rawSteps.entries()) {
    if (raw.type !== StepType.CustomStep) {
      const clean = JSON.parse(JSON.stringify(raw)) as Record<string, unknown>;
      steps.push({ ...clean, ...(pending ?? { id: newId(raw.type) }) } as unknown as WorkflowStep);
      pending = undefined;
      continue;
    }
    const isStepMeta = raw.name === STEP_META;
    if (isStepMeta && pending) throw new RecorderFormatError(`step ${i}: two "${STEP_META}" steps in a row`);
    if (isStepMeta) {
      pending = raw.parameters as StepMeta;
      continue;
    }
    if (pending) throw new RecorderFormatError(`step ${i}: "${STEP_META}" must be followed by a standard step`);
    const type = raw.name.startsWith(PREFIX) ? raw.name.slice(PREFIX.length) : undefined;
    if (!type || !EXTENSION_TYPES.has(type)) throw new RecorderFormatError(`step ${i}: unsupported customStep "${raw.name}"`);
    steps.push(raw.parameters as WorkflowStep);
  }
  if (pending) throw new RecorderFormatError(`"${STEP_META}" at the end of the recording has no step to attach to`);
  return steps;
}

function workflowFromMeta(meta: WorkflowMeta, recording: Schema.UserFlow, steps: WorkflowStep[]): ValidationResult {
  const strategies = [...meta.otherStrategies];
  strategies.splice(meta.strategy.index, 0, { id: meta.strategy.id, kind: meta.strategy.kind, steps });
  return parseWorkflow(
    dropUndefined({
      flowFormat: meta.flowFormat,
      flowId: meta.flowId,
      version: meta.version,
      title: recording.title,
      source: meta.source,
      target: meta.target,
      constants: meta.constants,
      timeout: meta.timeout ?? recording.timeout,
      selectorAttribute: recording.selectorAttribute,
      strategies,
    }),
  );
}

function workflowFromDefaults(defaults: ImportDefaults, recording: Schema.UserFlow, steps: WorkflowStep[]): ValidationResult {
  return parseWorkflow(
    dropUndefined({
      flowFormat: WORKFLOW_FORMAT,
      flowId: defaults.flowId,
      version: 1,
      title: recording.title,
      source: defaults.source,
      target: defaults.target,
      timeout: recording.timeout,
      selectorAttribute: recording.selectorAttribute,
      strategies: [{ id: "ui", kind: "ui", steps }],
    }),
  );
}
