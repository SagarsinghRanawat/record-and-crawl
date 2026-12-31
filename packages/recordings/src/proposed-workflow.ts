/** The parts of a Workflow that say how its List and Fields are found, and a copy of it with other selectors there. */
import type { Workflow, WorkflowStep } from "@webcrawler/dsl";
import type { Selector } from "@webcrawler/executor";

/** What finds the List and each Field: one selector each. */
export interface ChosenSelectors {
  list?: string | undefined;
  fields: ReadonlyMap<string, string>;
}

type ReadingStep = Extract<WorkflowStep, { type: "forEach" | "extract" | "paginate" }>;

const isReading = (step: WorkflowStep): step is ReadingStep => step.type === "forEach" || step.type === "extract" || step.type === "paginate";

/** The selectors of the first List the steps go through, at any depth. */
function listSelectors(steps: readonly WorkflowStep[]): Selector[] | undefined {
  for (const step of steps) {
    if (step.type === "forEach") return step.itemSelectors;
    const inner = "steps" in step ? listSelectors(step.steps) : undefined;
    if (inner) return inner;
  }
  return undefined;
}

/** The compiler gives the wait for the List the same selectors as the loop over it. */
function isListWait(step: WorkflowStep, list: Selector[] | undefined): boolean {
  return step.type === "waitForElement" && !!list && JSON.stringify(step.selectors) === JSON.stringify(list);
}

const uiStrategyOf = (workflow: Workflow) => workflow.strategies.find((strategy) => strategy.kind === "ui");

function withUiSteps(workflow: Workflow, change: (steps: WorkflowStep[]) => WorkflowStep[]): Workflow {
  const ui = uiStrategyOf(workflow);
  const strategies = workflow.strategies.map((strategy) => (strategy === ui ? { ...strategy, steps: change(strategy.steps) } : strategy));
  return { ...workflow, strategies };
}

/** The id of the step that waits for the List. */
export function listWaitId(workflow: Workflow): string | undefined {
  const steps = uiStrategyOf(workflow)?.steps ?? [];
  const list = listSelectors(steps);
  return steps.find((step) => isListWait(step, list))?.id;
}

/** Only the steps that lead to where the List or the Fields are read, without the wait that needs the List's selectors. */
export function stepsBeforeReading(workflow: Workflow): Workflow {
  return withUiSteps(workflow, (steps) => {
    const list = listSelectors(steps);
    const reading = steps.findIndex(isReading);
    const before = reading === -1 ? steps : steps.slice(0, reading);
    return before.filter((step) => !isListWait(step, list));
  });
}

/** A copy of the Workflow that finds the List and the Fields with `chosen` only. Everything else stays. */
export function withSelectors(workflow: Workflow, chosen: ChosenSelectors): Workflow {
  return withUiSteps(workflow, (steps) => {
    const list = listSelectors(steps);
    const replace = (all: readonly WorkflowStep[]): WorkflowStep[] => all.map((step) => replaceIn(step, { list, chosen, replace }));
    return replace(steps);
  });
}

interface Replacement {
  /** The List's selectors so far. */
  list: Selector[] | undefined;
  chosen: ChosenSelectors;
  replace: (steps: readonly WorkflowStep[]) => WorkflowStep[];
}

function replaceIn(step: WorkflowStep, { list, chosen, replace }: Replacement): WorkflowStep {
  if (step.type === "waitForElement" && chosen.list && isListWait(step, list)) return { ...step, selectors: [chosen.list] };
  if (step.type === "forEach") return { ...step, itemSelectors: chosen.list ? [chosen.list] : step.itemSelectors, steps: replace(step.steps) };
  if (step.type === "paginate") return { ...step, steps: replace(step.steps) };
  if (step.type !== "extract") return step;
  const fields = step.fields.map((field) => {
    const selector = chosen.fields.get(field.field);
    return selector ? { ...field, selectors: [selector] } : field;
  });
  return { ...step, fields };
}
