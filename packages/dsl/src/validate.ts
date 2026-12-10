/**
 * Workflow validation = structural (zod) + semantic checks that span steps and sections.
 * Every issue carries a JSON-Pointer-like path so an LLM repair or a human can find it.
 */
import { z } from "zod";
import {
  API_STRATEGY_STEP_TYPES,
  BROWSER_ONLY_PAGINATION,
  BROWSER_ONLY_STEP_TYPES,
  CUSTOM_KEY_PATTERN,
  EXTRA_INFO_PREFIX,
  EXTRACTABLE_ROOT_FIELDS,
  FORBIDDEN_REQUEST_HEADERS,
  REQUIRED_TARGET_FIELDS,
  RESERVED_FIELD_NAMES,
} from "./constants.js";
import { Workflow, RequestIdentity, type Strategy, type WorkflowStep } from "./schema.js";

export interface Issue {
  /** JSON Pointer into the Workflow document, e.g. `/strategies/0/steps/3/selectors`. */
  path: string;
  message: string;
  /** `schema` = shape/type error; `semantic` = cross-reference or rule error. */
  kind: "schema" | "semantic";
}

export type ValidationResult =
  | { ok: true; workflow: Workflow }
  | { ok: false; issues: Issue[] };

function pointer(path: readonly PropertyKey[]): string {
  return path.length ? "/" + path.map((p) => String(p).replace(/~/g, "~0").replace(/\//g, "~1")).join("/") : "";
}

/** Structural parse only (defaults applied). */
export function parseWorkflow(input: unknown): ValidationResult {
  const result = Workflow.safeParse(input);
  if (result.success) return { ok: true, workflow: result.data };
  return {
    ok: false,
    issues: result.error.issues.map((i) => ({ path: pointer(i.path), message: i.message, kind: "schema" as const })),
  };
}

export type RequestIdentityResult = { ok: true; identity: RequestIdentity } | { ok: false; issues: Issue[] };

/**
 * Checks a Request identity on its own, by the rules a Workflow's `request` must meet: no credentials, cookies or
 * browser-owned headers, and the User-Agent in its own key. Issue paths point into the Workflow (`/request/...`).
 */
export function validateRequestIdentity(input: unknown): RequestIdentityResult {
  const parsed = RequestIdentity.safeParse(input);
  if (!parsed.success) {
    return { ok: false, issues: parsed.error.issues.map((i) => ({ path: pointer(["request", ...i.path]), message: i.message, kind: "schema" as const })) };
  }
  const issues = requestIdentityRules(parsed.data);
  return issues.length ? { ok: false, issues } : { ok: true, identity: parsed.data };
}

function requestIdentityRules(identity: RequestIdentity): Issue[] {
  return Object.keys(identity.headers ?? {}).flatMap((name) => {
    const lower = name.toLowerCase();
    if (!(FORBIDDEN_REQUEST_HEADERS as readonly string[]).includes(lower)) return [];
    const message =
      lower === "user-agent"
        ? "set the User-Agent with request.userAgent"
        : `"${name}" may not be set in a Workflow: Workflows are shared, so they carry no credentials, cookies or browser-owned headers`;
    return [{ path: `/request/headers/${name}`, message, kind: "semantic" as const }];
  });
}

const TEMPLATE =/\{\{\s*([a-zA-Z_][\w]*)(?:\.[\w.]+)?\s*\}\}/g;
const BUILTIN_VARS = new Set(["page", "offset", "cursor", "record"]);

type Report = (path: string, message: string) => void;
type TargetField = Workflow["target"]["fields"][number];
type FieldMap = Map<string, TargetField>;

interface StrategyCheck {
  strategy: Strategy;
  declared: FieldMap;
  produced: Set<string>;
  stepIds: Map<string, string>;
  report: Report;
}

interface StepScope {
  path: string;
  scopes: readonly string[];
  mode: "browser" | "http" | undefined;
}

interface StrategiesCheck {
  workflow: Workflow;
  declared: FieldMap;
  constants: Set<string>;
  report: Report;
}

function isIn(list: readonly string[], value: string): boolean {
  return list.includes(value);
}

function isValidRegExp(pattern: string): boolean {
  // An invalid pattern is reported as a validation issue, not thrown.
  try {
    new RegExp(pattern);
    return true;
  } catch {
    return false;
  }
}

/** Semantic checks on an already-parsed Workflow. */
export function checkWorkflow(workflow: Workflow): Issue[] {
  const issues: Issue[] = [];
  const report: Report = (path, message) => issues.push({ path, message, kind: "semantic" });
  const declared: FieldMap = new Map(workflow.target.fields.map((f) => [f.name, f]));
  const constants = new Set(Object.keys(workflow.constants ?? {}));

  checkFieldNames(workflow.target.fields, report);
  if (workflow.target.schema === "filings") checkFilingsTarget(workflow.target, declared, report);
  else checkCustomKeys(workflow.target.fields, report);
  checkDedupeKey(workflow.target, declared, report);
  checkConstants(constants, declared, report);
  if (workflow.request) issues.push(...requestIdentityRules(workflow.request));
  checkStrategies({ workflow, declared, constants, report });
  return issues;
}

function checkFieldNames(fields: TargetField[], report: Report): void {
  const seen = new Set<string>();
  fields.forEach((f, i) => {
    if (seen.has(f.name)) report(`/target/fields/${i}/name`, `field "${f.name}" is declared twice`);
    seen.add(f.name);
    if (f.pattern !== undefined && !isValidRegExp(f.pattern)) {
      report(`/target/fields/${i}/pattern`, "pattern is not a valid regular expression");
    }
  });
}

function checkFilingsTarget(target: Workflow["target"], declared: FieldMap, report: Report): void {
  target.fields.forEach((f, i) => {
    const isRoot = isIn(EXTRACTABLE_ROOT_FIELDS, f.name);
    if (isRoot || f.name.startsWith(EXTRA_INFO_PREFIX)) return;
    report(`/target/fields/${i}/name`, `"${f.name}" is not a filings field: use a root field or ${EXTRA_INFO_PREFIX}<key>, or schema "custom"`);
  });
  for (const req of REQUIRED_TARGET_FIELDS) {
    const f = declared.get(req);
    if (!f) report("/target/fields", `required root field "${req}" must be declared`);
    else if (!f.required) report(`/target/fields/${target.fields.indexOf(f)}/required`, `"${req}" must be required`);
  }
  if (target.dedupeKey === undefined) report("/target/dedupeKey", "filings Workflows need a dedupeKey");
}

function checkCustomKeys(fields: TargetField[], report: Report): void {
  fields.forEach((f, i) => {
    const path = `/target/fields/${i}/name`;
    if (!CUSTOM_KEY_PATTERN.test(f.name)) report(path, `"${f.name}" must be a snake_case key in a custom Workflow`);
    else if (isIn(RESERVED_FIELD_NAMES, f.name)) report(path, `"${f.name}" is added to every Item by the crawler; choose another key`);
  });
}

function checkDedupeKey(target: Workflow["target"], declared: FieldMap, report: Report): void {
  if (target.dedupeKey === undefined || declared.has(target.dedupeKey)) return;
  report("/target/dedupeKey", `dedupeKey "${target.dedupeKey}" is not a declared field`);
}

function checkConstants(constants: Set<string>, declared: FieldMap, report: Report): void {
  for (const key of constants) {
    if (!declared.has(key)) report(`/constants/${key}`, `constant "${key}" is not a declared field`);
  }
}

function checkStrategies({ workflow, declared, constants, report }: StrategiesCheck): void {
  const stepIds = new Map<string, string>();
  const strategyIds = new Set<string>();
  workflow.strategies.forEach((strategy, si) => {
    const sPath = `/strategies/${si}`;
    if (strategyIds.has(strategy.id)) report(`${sPath}/id`, `strategy id "${strategy.id}" is used twice`);
    strategyIds.add(strategy.id);

    const produced = new Set<string>(constants);
    const check: StrategyCheck = { strategy, declared, produced, stepIds, report };
    walkSteps(check, strategy.steps, { path: `${sPath}/steps`, scopes: [], mode: undefined });

    for (const f of workflow.target.fields) {
      if (f.required && !produced.has(f.name)) report(sPath, `strategy "${strategy.id}" never produces required field "${f.name}"`);
    }
  });
}

function walkSteps(check: StrategyCheck, steps: WorkflowStep[], scope: StepScope): void {
  steps.forEach((step, i) => checkStep(check, step, { ...scope, path: `${scope.path}/${i}` }));
}

function checkStep(check: StrategyCheck, step: WorkflowStep, scope: StepScope): void {
  const { report } = check;
  const mode = step.mode ?? scope.mode;
  checkStepId(check, step, scope.path);
  if (mode === "http" && isIn(BROWSER_ONLY_STEP_TYPES, step.type)) {
    report(`${scope.path}/mode`, `"${step.type}" needs a browser and cannot run in http mode`);
  }
  if (check.strategy.kind === "api" && !isIn(API_STRATEGY_STEP_TYPES, step.type)) {
    report(`${scope.path}/type`, `"${step.type}" is not allowed in an api strategy (only ${API_STRATEGY_STEP_TYPES.join(", ")})`);
  }
  checkTemplates(step, scope, report);

  switch (step.type) {
    case "extract":
      return checkExtractStep(check, step, scope);
    case "download":
      return checkDownloadStep(check, step, scope.path);
    case "httpRequest":
      return checkHttpRequestStep(check, step, scope.path);
    case "paginate":
      return checkPaginateStep(check, step, { ...scope, mode });
    case "forEach":
      return checkForEachStep(check, step, { ...scope, mode });
    default:
      return; // other step types have no rules of their own
  }
}

function checkStepId(check: StrategyCheck, step: WorkflowStep, path: string): void {
  const previous = check.stepIds.get(step.id);
  if (previous) check.report(`${path}/id`, `step id "${step.id}" is also used at ${previous}`);
  else check.stepIds.set(step.id, path);
}

function checkTemplates(step: WorkflowStep, scope: StepScope, report: Report): void {
  for (const [key, value] of Object.entries(step)) {
    if (typeof value !== "string") continue;
    for (const name of namesOutOfScope(value, scope.scopes)) {
      report(`${scope.path}/${key}`, `template variable "{{${name}}}" is not in scope`);
    }
  }
}

function namesOutOfScope(text: string, scopes: readonly string[]): string[] {
  const names = [...text.matchAll(TEMPLATE)].map((match) => match[1]!);
  return names.filter((name) => !BUILTIN_VARS.has(name) && !scopes.includes(name));
}

function checkExtractStep(check: StrategyCheck, step: Extract<WorkflowStep, { type: "extract" }>, scope: StepScope): void {
  const { report, declared, produced } = check;
  const { path } = scope;
  if (step.scope !== undefined && !scope.scopes.includes(step.scope)) {
    report(`${path}/scope`, `scope "${step.scope}" is not an enclosing forEach variable`);
  }
  step.fields.forEach((f, fi) => {
    if (!declared.has(f.field)) report(`${path}/fields/${fi}/field`, `field "${f.field}" is not declared in target.fields`);
    if (f.selectors === undefined && step.scope === undefined) {
      report(`${path}/fields/${fi}/selectors`, "selectors are required when extracting outside a forEach scope");
    }
    if (f.regex !== undefined && !isValidRegExp(f.regex)) {
      report(`${path}/fields/${fi}/regex`, "regex is not a valid regular expression");
    }
    produced.add(f.field);
  });
}

function checkDownloadStep(check: StrategyCheck, step: Extract<WorkflowStep, { type: "download" }>, path: string): void {
  const { report, declared, produced } = check;
  const field = declared.get(step.field);
  if (!field) report(`${path}/field`, `field "${step.field}" is not declared in target.fields`);
  else if (field.type !== "url") report(`${path}/field`, `download field "${step.field}" must have type "url"`);
  if (!produced.has(step.field)) report(`${path}/field`, `"${step.field}" is downloaded before any step produces it`);
}

function checkHttpRequestStep(check: StrategyCheck, step: Extract<WorkflowStep, { type: "httpRequest" }>, path: string): void {
  for (const field of Object.keys(step.mapping)) {
    if (!check.declared.has(field)) check.report(`${path}/mapping/${field}`, `field "${field}" is not declared in target.fields`);
    check.produced.add(field);
  }
}

function checkPaginateStep(check: StrategyCheck, step: Extract<WorkflowStep, { type: "paginate" }>, scope: StepScope): void {
  const { path, mode } = scope;
  if (step.strategy !== "infiniteScroll" && !step.selectors) check.report(`${path}/selectors`, `"${step.strategy}" pagination needs selectors`);
  if (mode === "http" && isIn(BROWSER_ONLY_PAGINATION, step.strategy)) {
    check.report(`${path}/strategy`, `"${step.strategy}" pagination needs a browser`);
  }
  walkSteps(check, step.steps, { ...scope, path: `${path}/steps` });
}

function checkForEachStep(check: StrategyCheck, step: Extract<WorkflowStep, { type: "forEach" }>, scope: StepScope): void {
  const { path } = scope;
  if (scope.scopes.includes(step.as)) check.report(`${path}/as`, `variable "${step.as}" shadows an enclosing forEach`);
  if (BUILTIN_VARS.has(step.as)) check.report(`${path}/as`, `"${step.as}" is a reserved variable name`);
  walkSteps(check, step.steps, { ...scope, path: `${path}/steps`, scopes: [...scope.scopes, step.as] });
}

/** Full validation: structure, then semantics. Use this before running, storing or promoting a Workflow. */
export function validateWorkflow(input: unknown): ValidationResult {
  const parsed = parseWorkflow(input);
  if (!parsed.ok) return parsed;
  const issues = checkWorkflow(parsed.workflow);
  return issues.length ? { ok: false, issues } : parsed;
}

/** JSON Schema (draft 2020-12) of the Workflow document, for LLM prompts, editors and external tools. */
export function workflowJsonSchema(): Record<string, unknown> {
  return z.toJSONSchema(Workflow, { target: "draft-2020-12", io: "input" }) as Record<string, unknown>;
}

export function formatIssues(issues: Issue[]): string {
  return issues.map((i) => `${i.path || "/"}: ${i.message}`).join("\n");
}
