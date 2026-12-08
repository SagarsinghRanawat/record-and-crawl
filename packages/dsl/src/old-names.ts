/**
 * The old *flow* names, kept as aliases of the glossary's names until the contract step removes them.
 * On-disk names do not change: the `webcrawler.flow/v1` format tag and the `flowFormat` / `flowId` keys stay.
 */
import { WORKFLOW_FORMAT } from "./constants.js";
import { Workflow, WorkflowStep } from "./schema.js";
import { checkWorkflow, parseWorkflow, validateWorkflow, workflowJsonSchema } from "./validate.js";
import { applyWorkflowPatch, diffWorkflows } from "./patch.js";

export const FLOW_FORMAT = WORKFLOW_FORMAT;
export const Flow = Workflow;
export type Flow = Workflow;
export const FlowStep = WorkflowStep;
export type FlowStep = WorkflowStep;
export const parseFlow = parseWorkflow;
export const checkFlow = checkWorkflow;
export const validateFlow = validateWorkflow;
export const flowJsonSchema = workflowJsonSchema;
export const applyFlowPatch = applyWorkflowPatch;
export const diffFlows = diffWorkflows;
