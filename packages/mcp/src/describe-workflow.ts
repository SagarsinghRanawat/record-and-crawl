/** A Workflow's steps in plain words, for the person who decides whether it does what they want. */
import type { Fingerprint, Workflow, WorkflowStep } from "@webcrawler/dsl";
import type { z } from "zod";

interface Named {
  fingerprint?: Pick<z.infer<typeof Fingerprint>, "tag" | "text" | "nearLabel" | "attributes"> | undefined;
}

/** What the website calls an element, quoted, so website text never reads as part of the sentence. */
function nameOf({ fingerprint }: Named): string {
  const name = fingerprint?.text || fingerprint?.nearLabel;
  return name ? JSON.stringify(name.slice(0, 80)) : `a ${fingerprint?.tag ?? "page"} element`;
}

/** A form control by its own name: its text is what it holds, which for a drop-down is every option. */
function controlNameOf(step: Named): string {
  const name = step.fingerprint?.attributes?.["aria-label"] ?? step.fingerprint?.attributes?.name;
  return name ? JSON.stringify(name.slice(0, 80)) : nameOf(step);
}

/** Undefined for steps that only wait or prepare the window. */
function describeStep(step: WorkflowStep): string | undefined {
  switch (step.type) {
    case "navigate":
      return `Open ${step.url}`;
    case "click":
      return `Click ${nameOf(step)}${step.optional ? ", if it appears" : ""}`;
    case "hover":
      return `Rest the pointer on ${nameOf(step)}`;
    case "change":
      return `Set ${controlNameOf(step)} to ${JSON.stringify(step.value)}`;
    case "keyDown":
      return `Press ${step.key}`;
    case "forEach":
      return "For each entry in the List:";
    case "extract":
      return `Collect ${step.fields.map((field) => field.field).join(", ")}`;
    case "paginate":
      return `On each page, until ${nameOf(step)} leads no further:`;
    case "download":
      return `Files behind ${step.field} are not saved yet: a Replay collects their addresses`;
    case "setViewport":
    case "waitForElement":
    case "keyUp":
      return undefined;
    default:
      return `Do "${step.type}"`;
  }
}

export function describeWorkflow(workflow: Workflow): string {
  const steps = workflow.strategies.find((strategy) => strategy.kind === "ui")?.steps ?? [];
  return describeSteps(steps, 0).join("\n");
}

function describeSteps(steps: readonly WorkflowStep[], depth: number): string[] {
  return steps.flatMap((step) => {
    const line = describeStep(step);
    const inner = "steps" in step ? describeSteps(step.steps, line ? depth + 1 : depth) : [];
    return line ? [`${"  ".repeat(depth)}- ${line}`, ...inner] : inner;
  });
}
