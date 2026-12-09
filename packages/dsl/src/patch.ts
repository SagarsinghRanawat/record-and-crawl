/**
 * RFC 6902 JSON Patch helpers. The LLM repair step only ever returns a patch; these functions apply it safely,
 * diff versions for review, and classify a patch for the promotion policy (design Q16):
 *   - "locator"    → only selectors / fingerprints / timeouts change → may auto-promote after sandbox validation
 *   - "structural" → anything else (steps added/removed/reordered, fields, modes, strategies…) → needs approval
 */
import jsonPatch from "fast-json-patch";
import type { Operation } from "fast-json-patch";
import type { Workflow } from "./schema.js";
import { validateWorkflow, type ValidationResult } from "./validate.js";

const { applyPatch, compare, validate: validatePatchOps } = jsonPatch;

export type PatchOperation = Operation;
export type PatchClass = "locator" | "structural";

export type PatchResult = ValidationResult;

/** Keys whose subtree a locator-only patch may touch. */
const LOCATOR_KEYS = new Set(["selectors", "itemSelectors", "fingerprint", "timeout"]);
/** Keys a patch may never touch: identity and versioning are managed by the system. */
const PROTECTED_PATHS = [/^\/flowFormat$/, /^\/flowId$/, /^\/version$/];

function segments(path: string): string[] {
  return path
    .split("/")
    .slice(1)
    .map((s) => s.replace(/~1/g, "/").replace(/~0/g, "~"));
}

function isLocatorPath(path: string): boolean {
  const segs = segments(path);
  // A locator key must appear below a step (…/steps/<n>/<key>…) or a field extraction (…/fields/<n>/<key>…).
  for (let i = 2; i < segs.length; i++) {
    const container = segs[i - 2];
    if (LOCATOR_KEYS.has(segs[i]!) && (container === "steps" || container === "fields") && /^\d+$/.test(segs[i - 1]!)) {
      return true;
    }
  }
  return false;
}

export function classifyPatch(ops: PatchOperation[]): PatchClass {
  for (const op of ops) {
    if (!isLocatorPath(op.path)) return "structural";
    if ((op.op === "move" || op.op === "copy") && !isLocatorPath(op.from)) return "structural";
  }
  return "locator";
}

/**
 * Applies a patch to a copy of `workflow` and validates the result. Never mutates the input.
 * Fails on malformed operations, failed `test` ops, protected paths, or an invalid resulting Workflow.
 */
export function applyWorkflowPatch(workflow: Workflow, ops: PatchOperation[]): PatchResult {
  for (const [i, op] of ops.entries()) {
    if (PROTECTED_PATHS.some((re) => re.test(op.path))) {
      return { ok: false, issues: [{ path: `/${i}`, message: `patch may not modify ${op.path}`, kind: "semantic" }] };
    }
  }
  const doc = structuredClone(workflow);
  const opError = validatePatchOps(ops, doc);
  if (opError) {
    return { ok: false, issues: [{ path: `/${opError.index ?? 0}`, message: `${opError.name}: ${opError.message.split("\n")[0]}`, kind: "schema" }] };
  }
  let patched: unknown;
  try {
    patched = applyPatch(doc, ops, true, true).newDocument;
  } catch (e) {
    return { ok: false, issues: [{ path: "", message: (e as Error).message.split("\n")[0] ?? "patch failed", kind: "schema" }] };
  }
  return validateWorkflow(patched);
}

/** Patch that turns `from` into `to` (for review diffs and storing heal history). */
export function diffWorkflows(from: Workflow, to: Workflow): PatchOperation[] {
  return compare(from, to);
}
