/**
 * An agent's Proposal: which selectors find the List and the Fields that were marked, and nothing else (ADR 0006). The
 * check replays the Workflow with them in a fresh session, and keeps them only when the marked values come back and nothing
 * stands out in the other entries, or the agent confirms that the website is like that. Until then the Workflow stays.
 */
import type { Workflow } from "@webcrawler/dsl";
import { findNonStandardSelectors, isWorthAsking, type EntryFinding, type ReplayEvent } from "@webcrawler/executor";
import { z } from "zod";
import { hashWorkflow, type RecordingFolder } from "./folder.js";
import { listWaitId, withSelectors } from "./proposed-workflow.js";
import type { Annotations, Recording } from "./recording.js";
import { acceptedProposal, replayWorkflow, unattendedItemLimit, type ReplaySummary } from "./replay.js";

const ProposedSelector = z.string().min(1).max(1000);

/** Strict: a key that is not here (a step, an address, a value, a script) is refused, not ignored. */
export const Proposal = z.strictObject({
  /** Finds every entry of the List. Only when a List was marked. */
  list: ProposedSelector.optional(),
  /** One for each marked Field. A Field in the List is looked up inside its entry, any other in the page. */
  fields: z.array(z.strictObject({ name: z.string(), selector: ProposedSelector })),
});
export type Proposal = z.infer<typeof Proposal>;

/** Names one finding the agent was asked about, as its answer that the website is like that. */
export const Confirmation = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("empty-field"), field: z.string() }),
  z.strictObject({ kind: z.literal("other-part"), field: z.string() }),
  z.strictObject({ kind: z.literal("outside-list") }),
]);
export type Confirmation = z.infer<typeof Confirmation>;

export type ProposalOutcome =
  /** Saved in the Workflow. `confirmed`: what stands out in its entries, as the agent confirmed. `entries`: what the List selector found on the first page, beside the count while recording. */
  | { status: "accepted"; replay: ReplaySummary; confirmed: EntryFinding[]; entries?: { found: number; counted: number } }
  /**
   * The marked values came back, but this stands out in the other entries. A question, not a failure: the same Proposal is
   * accepted when the agent confirms all of it.
   */
  | { status: "unconfirmed"; findings: EntryFinding[] }
  /** It does not have exactly one selector for each mark. */
  | { status: "not-the-marks"; problems: string[] }
  | { status: "not-standard"; selectors: string[] }
  /** The person has approved the Workflow, before the check or while it ran. */
  | { status: "approved" }
  /** The Workflow was changed while the check ran. */
  | { status: "changed" }
  /** The List selector found no entry. */
  | { status: "no-entries"; selector?: string | undefined }
  /** `empty`: the Fields whose selector gave nothing in the marked entries. */
  | { status: "values-differ"; replay: ReplaySummary; empty: Proposal["fields"] }
  /** The Replay did not get to the end: the website refused it, a step failed, or it was stopped. */
  | { status: "replay-failed"; error: string };

type Refused = Exclude<ProposalOutcome, { status: "accepted" }>;
/** The marked values came back. Nothing is saved yet. */
type Passed = Omit<Extract<ProposalOutcome, { status: "accepted" }>, "status" | "confirmed"> & { status: "passed" };

const STOPPED: Refused = { status: "replay-failed", error: "It was stopped." };

export interface CheckProposalOptions {
  /** Counts only for what the agent was asked about these same selectors. */
  confirmed?: readonly Confirmation[] | undefined;
  signal?: AbortSignal;
  /** Called with each thing the Replay reports. */
  onEvent?: (e: ReplayEvent) => void;
}

/** Checks a Proposal for the folder's Workflow, and saves the Workflow with its selectors when it is accepted. */
export async function checkProposal(
  folder: RecordingFolder,
  proposal: Proposal,
  opts: CheckProposalOptions = {},
): Promise<ProposalOutcome> {
  const workflow = folder.workflow();
  if (!workflow) throw new Error(`Cannot check a Proposal for ${folder.id}: it has no Workflow yet. Record it again.`);
  if (folder.isApproved()) return { status: "approved" };
  const recording = folder.recording();
  const problems = differencesFromMarks(proposal, recording.annotations);
  if (problems.length) return { status: "not-the-marks", problems };
  const selectors = [...(proposal.list ? [proposal.list] : []), ...proposal.fields.map((field) => field.selector)];
  const nonStandard = await findNonStandardSelectors(selectors, opts.signal).catch((e: unknown) => {
    if (!opts.signal?.aborted) throw e;
    return [];
  });
  if (opts.signal?.aborted) return STOPPED;
  if (nonStandard.length) return { status: "not-standard", selectors: nonStandard };

  const fields = new Map(proposal.fields.map((field) => [field.name, field.selector]));
  const proposed = withSelectors(workflow, { list: proposal.list, fields });
  const checked = await replayProposed(proposed, { folder, recording, proposal, opts });
  if (checked.status !== "passed") return checked;
  if (folder.isApproved()) return { status: "approved" };
  const current = folder.workflow();
  if (!current || hashWorkflow(current) !== hashWorkflow(workflow)) return { status: "changed" };
  const findings = checked.replay.comparison?.findings?.filter(isWorthAsking) ?? [];
  if (!isConfirmed(findings, { folder, proposed, confirmed: opts.confirmed ?? [] })) {
    folder.saveProposalQuestion(proposed, findings);
    return { status: "unconfirmed", findings };
  }
  folder.saveAcceptedProposal(folder.saveWorkflow(proposed), findings);
  return { ...checked, status: "accepted", confirmed: findings };
}

interface Answered {
  folder: RecordingFolder;
  proposed: Workflow;
  confirmed: readonly Confirmation[];
}

/** True when the agent was asked about each finding, for these selectors, and has confirmed it. */
function isConfirmed(findings: readonly EntryFinding[], { folder, proposed, confirmed }: Answered): boolean {
  const asked = folder.proposal()?.asked;
  const askedNow = asked?.workflowHash === hashWorkflow(proposed) ? asked.findings : [];
  return findings.every((finding) => [askedNow, confirmed].every((all) => all.some((other) => isSameFinding(finding, other))));
}

const isSameFinding = (a: Confirmation, b: Confirmation): boolean =>
  a.kind === b.kind && ("field" in a ? a.field : undefined) === ("field" in b ? b.field : undefined);

/**
 * What the person should know before approving, with the counts of the Watch replay they saw: all that the agent confirmed,
 * and anything else that would have been asked about.
 */
export function findingsToApprove(folder: RecordingFolder, watched: ReplaySummary): EntryFinding[] {
  const workflow = folder.workflow();
  const confirmed = (workflow && acceptedProposal(folder, workflow)?.confirmed) ?? [];
  const found = watched.comparison?.findings ?? [];
  const isKnown = (finding: EntryFinding) => confirmed.some((other) => isSameFinding(finding, other));
  const gone = confirmed.filter((finding) => !found.some((other) => isSameFinding(finding, other)));
  return [
    ...found.filter((finding) => isKnown(finding) || isWorthAsking(finding)),
    ...gone.map((finding) => ({ ...finding, count: 0, of: watched.items.length })),
  ];
}

/** A marked Field whose selector gave nothing: in every Item, or in the Item that agrees with a marked one on other Fields. */
function emptyFields({ fields }: Proposal, { replay, recording }: { replay: ReplaySummary; recording: Recording }): Proposal["fields"] {
  const isMarked = (name: string): boolean => recording.golden.some((values) => values[name]);
  const isEmpty = (name: string): boolean =>
    replay.items.every((item) => !item[name]) || !!replay.comparison?.mismatches.some(({ field, actual }) => field === name && !actual);
  return fields.filter(({ name }) => isMarked(name) && isEmpty(name));
}

/** What is missing from the Proposal, or in it without being marked. */
function differencesFromMarks({ list, fields }: Proposal, annotations: Annotations): string[] {
  const marked = new Set(annotations.fields.map((field) => field.field));
  const names = fields.map((field) => field.name);
  const problems: string[] = [];
  if (annotations.list && !list) problems.push("The marked List has no selector.");
  if (!annotations.list && list) problems.push("No List was marked, so there can be no selector for one.");
  for (const name of marked) if (!names.includes(name)) problems.push(`The marked Field ${name} has no selector.`);
  for (const name of new Set(names)) {
    if (!marked.has(name)) problems.push(`No Field ${JSON.stringify(name)} was marked.`);
    if (names.indexOf(name) !== names.lastIndexOf(name)) problems.push(`The Field ${JSON.stringify(name)} has more than one selector.`);
  }
  return problems;
}

interface CheckContext {
  folder: RecordingFolder;
  recording: Recording;
  proposal: Proposal;
  opts: CheckProposalOptions;
}

/** Replays the proposed Workflow, hidden and without saving anything. */
async function replayProposed(proposed: Workflow, { folder, recording, proposal, opts }: CheckContext): Promise<Passed | Refused> {
  let found: number | undefined;
  const replay = await replayWorkflow(proposed, {
    ...opts,
    readPaths: true,
    comparedWith: recording,
    maxItems: folder.metadata()?.agent?.maxItems ?? unattendedItemLimit(recording),
    onEvent: (e) => {
      opts.onEvent?.(e);
      if (e.type === "entries") found ??= e.count;
    },
  });
  if (opts.signal?.aborted) return STOPPED;
  const noEntries: Refused = { status: "no-entries", selector: proposal.list };
  if (replay.failedStep !== undefined && replay.failedStep === listWaitId(proposed)) return noEntries;
  if (!replay.endReason) return { status: "replay-failed", error: replay.error ?? replay.endedText };
  if (!replay.items.length) return noEntries;
  if (!replay.comparison?.ok) return { status: "values-differ", replay, empty: emptyFields(proposal, { replay, recording }) };
  const { list } = recording.annotations;
  return list && found !== undefined ? { status: "passed", replay, entries: { found, counted: list.count } } : { status: "passed", replay };
}
