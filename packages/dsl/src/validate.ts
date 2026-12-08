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
import { Workflow, RequestIdentity, type WorkflowStep } from "./schema.js";

export interface Issue {
  /** JSON Pointer into the Workflow document, e.g. `/strategies/0/steps/3/selectors`. */
  path: string;
  message: string;
  /** `schema` = shape/type error; `semantic` = cross-reference or rule error. */
  kind: "schema" | "semantic";
}

export type ValidationResult =
  | { ok: true; workflow: Workflow; /** Old name of `workflow`, kept until the contract step. */ flow: Workflow }
  | { ok: false; issues: Issue[] };

function pointer(path: readonly PropertyKey[]): string {
  return path.length ? "/" + path.map((p) => String(p).replace(/~/g, "~0").replace(/\//g, "~1")).join("/") : "";
}

/** Structural parse only (defaults applied). */
export function parseWorkflow(input: unknown): ValidationResult {
  const result = Workflow.safeParse(input);
  if (result.success) return { ok: true, workflow: result.data, flow: result.data };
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

/** Semantic checks on an already-parsed Workflow. */
export function checkWorkflow(workflow: Workflow): Issue[] {
  const issues: Issue[] = [];
  const add = (path: string, message: string) => issues.push({ path, message, kind: "semantic" });

  const declared = new Map(workflow.target.fields.map((f) => [f.name, f]));
  const constants = new Set(Object.keys(workflow.constants ?? {}));

  // Target section.
  const seenFields = new Set<string>();
  workflow.target.fields.forEach((f, i) => {
    if (seenFields.has(f.name)) add(`/target/fields/${i}/name`, `field "${f.name}" is declared twice`);
    seenFields.add(f.name);
    if (f.pattern !== undefined) {
      try {
        new RegExp(f.pattern);
      } catch {
        add(`/target/fields/${i}/pattern`, "pattern is not a valid regular expression");
      }
    }
  });
  if (workflow.target.schema === "filings") {
    workflow.target.fields.forEach((f, i) => {
      const root = (EXTRACTABLE_ROOT_FIELDS as readonly string[]).includes(f.name);
      if (!root && !f.name.startsWith(EXTRA_INFO_PREFIX)) {
        add(`/target/fields/${i}/name`, `"${f.name}" is not a filings field: use a root field or ${EXTRA_INFO_PREFIX}<key>, or schema "custom"`);
      }
    });
    for (const req of REQUIRED_TARGET_FIELDS) {
      const f = declared.get(req);
      if (!f) add("/target/fields", `required root field "${req}" must be declared`);
      else if (!f.required) add(`/target/fields/${workflow.target.fields.indexOf(f)}/required`, `"${req}" must be required`);
    }
    if (workflow.target.dedupeKey === undefined) add("/target/dedupeKey", "filings Workflows need a dedupeKey");
  } else {
    workflow.target.fields.forEach((f, i) => {
      if (!CUSTOM_KEY_PATTERN.test(f.name)) add(`/target/fields/${i}/name`, `"${f.name}" must be a snake_case key in a custom Workflow`);
      else if ((RESERVED_FIELD_NAMES as readonly string[]).includes(f.name)) {
        add(`/target/fields/${i}/name`, `"${f.name}" is added to every Item by the crawler; choose another key`);
      }
    });
  }
  if (workflow.target.dedupeKey !== undefined && !declared.has(workflow.target.dedupeKey)) {
    add("/target/dedupeKey", `dedupeKey "${workflow.target.dedupeKey}" is not a declared field`);
  }
  for (const key of constants) {
    if (!declared.has(key)) add(`/constants/${key}`, `constant "${key}" is not a declared field`);
  }

  // Request identity.
  if (workflow.request) issues.push(...requestIdentityRules(workflow.request));

  // Strategies.
  const stepIds = new Map<string, string>();
  const strategyIds = new Set<string>();

  workflow.strategies.forEach((strategy, si) => {
    const sPath = `/strategies/${si}`;
    if (strategyIds.has(strategy.id)) add(`${sPath}/id`, `strategy id "${strategy.id}" is used twice`);
    strategyIds.add(strategy.id);

    const produced = new Set<string>(constants);

    const walk = (steps: WorkflowStep[], path: string, scopes: string[], inheritedMode: "browser" | "http" | undefined) => {
      steps.forEach((step, i) => {
        const p = `${path}/${i}`;
        const prev = stepIds.get(step.id);
        if (prev) add(`${p}/id`, `step id "${step.id}" is also used at ${prev}`);
        else stepIds.set(step.id, p);

        const mode = step.mode ?? inheritedMode;
        if (mode === "http" && (BROWSER_ONLY_STEP_TYPES as readonly string[]).includes(step.type)) {
          add(`${p}/mode`, `"${step.type}" needs a browser and cannot run in http mode`);
        }
        if (strategy.kind === "api" && !(API_STRATEGY_STEP_TYPES as readonly string[]).includes(step.type)) {
          add(`${p}/type`, `"${step.type}" is not allowed in an api strategy (only ${API_STRATEGY_STEP_TYPES.join(", ")})`);
        }

        for (const [k, v] of Object.entries(step)) {
          if (typeof v !== "string") continue;
          for (const m of v.matchAll(TEMPLATE)) {
            const name = m[1]!;
            if (!BUILTIN_VARS.has(name) && !scopes.includes(name)) add(`${p}/${k}`, `template variable "{{${name}}}" is not in scope`);
          }
        }

        switch (step.type) {
          case "extract":
            if (step.scope !== undefined && !scopes.includes(step.scope)) {
              add(`${p}/scope`, `scope "${step.scope}" is not an enclosing forEach variable`);
            }
            step.fields.forEach((f, fi) => {
              if (!declared.has(f.field)) add(`${p}/fields/${fi}/field`, `field "${f.field}" is not declared in target.fields`);
              if (f.selectors === undefined && step.scope === undefined) {
                add(`${p}/fields/${fi}/selectors`, "selectors are required when extracting outside a forEach scope");
              }
              if (f.regex !== undefined) {
                try {
                  new RegExp(f.regex);
                } catch {
                  add(`${p}/fields/${fi}/regex`, "regex is not a valid regular expression");
                }
              }
              produced.add(f.field);
            });
            break;
          case "download": {
            const f = declared.get(step.field);
            if (!f) add(`${p}/field`, `field "${step.field}" is not declared in target.fields`);
            else if (f.type !== "url") add(`${p}/field`, `download field "${step.field}" must have type "url"`);
            if (!produced.has(step.field)) add(`${p}/field`, `"${step.field}" is downloaded before any step produces it`);
            break;
          }
          case "httpRequest":
            for (const field of Object.keys(step.mapping)) {
              if (!declared.has(field)) add(`${p}/mapping/${field}`, `field "${field}" is not declared in target.fields`);
              produced.add(field);
            }
            break;
          case "paginate":
            if (step.strategy !== "infiniteScroll" && !step.selectors) add(`${p}/selectors`, `"${step.strategy}" pagination needs selectors`);
            if (mode === "http" && (BROWSER_ONLY_PAGINATION as readonly string[]).includes(step.strategy)) {
              add(`${p}/strategy`, `"${step.strategy}" pagination needs a browser`);
            }
            walk(step.steps, `${p}/steps`, scopes, mode);
            break;
          case "forEach":
            if (scopes.includes(step.as)) add(`${p}/as`, `variable "${step.as}" shadows an enclosing forEach`);
            if (BUILTIN_VARS.has(step.as)) add(`${p}/as`, `"${step.as}" is a reserved variable name`);
            walk(step.steps, `${p}/steps`, [...scopes, step.as], mode);
            break;
        }
      });
    };
    walk(strategy.steps, `${sPath}/steps`, [], undefined);

    for (const f of workflow.target.fields) {
      if (f.required && !produced.has(f.name)) add(`${sPath}`, `strategy "${strategy.id}" never produces required field "${f.name}"`);
    }
  });

  return issues;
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
