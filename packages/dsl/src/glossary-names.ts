/**
 * The glossary's names for the Workflow format, exported beside the old *flow* names while the rename is under way
 * (expand step; the old names are deleted in the contract step). On-disk names do not change.
 */
import { FLOW_FORMAT } from "./constants.js";
import { Flow, FlowStep } from "./schema.js";
import { checkFlow, flowJsonSchema, parseFlow, validateFlow } from "./validate.js";
import { applyFlowPatch, diffFlows } from "./patch.js";

export const WORKFLOW_FORMAT = FLOW_FORMAT;
export const Workflow = Flow;
export type Workflow = Flow;
export const WorkflowStep = FlowStep;
export type WorkflowStep = FlowStep;
export const parseWorkflow = parseFlow;
export const checkWorkflow = checkFlow;
export const validateWorkflow = validateFlow;
export const workflowJsonSchema = flowJsonSchema;
export const applyWorkflowPatch = applyFlowPatch;
export const diffWorkflows = diffFlows;
