/** What happens to a Workflow once it is recorded: the person sees it, watches it, approves it, and it is tested and replayed. */
import {
  acceptedProposal,
  checkProposal,
  compareEntries,
  compileRecording,
  findingsToApprove,
  findRecording,
  hashWorkflow,
  hasUnresolvedFailure,
  isFailedProposal,
  listRecordings,
  proposalsLeft,
  replayRecording,
  runUnattendedTest,
  type Confirmation,
  type Item,
  type Proposal,
  type RecordingFolder,
  type ReplayRecordingOptions,
  type ReplaySummary,
} from "@webcrawler/recordings";
import type { Workflow } from "@webcrawler/dsl";
import {
  describeAccepted,
  describeComparison,
  describeNotAccepted,
  describeRefusal,
  describeVisitFailure,
  noteWindow,
} from "./describe-proposal.js";
import { quoteReplay } from "./describe-replay.js";
import { describeWorkflow } from "./describe-workflow.js";
import type { Person } from "./person.js";
import { Refusal } from "./refusal.js";
import { asWebsiteData } from "./website-data.js";

const SAMPLE_ITEMS = 10;
const MAX_LISTED = 30;
const NEXT_STEPS = "Next, with this id: compare_entries, propose_selectors, watch_replay, request_approval, unattended_test.";

export interface WorkflowsOptions {
  recordingsDir: string;
  person: Person;
  /** Hides the Watch replay too. For tests. */
  headless: boolean;
}

export interface ProposalToCheck {
  proposal: Proposal;
  /** What the agent was asked about these selectors, and says is how the website is. */
  confirmed?: Confirmation[] | undefined;
  signal: AbortSignal;
}

export class Workflows {
  /** The Watch replay each approval is asked for, and the version of the Workflow it ran. */
  private readonly watched = new Map<string, { version: string; replay: ReplaySummary }>();

  constructor(private readonly opts: WorkflowsOptions) {}

  /** Compiles a finished Recording and describes its Workflow. */
  compile(folder: RecordingFolder): string {
    const compiled = compileRecording(folder);
    if (!compiled.ok) throw new Refusal(`The Recording is saved, but no Workflow could be made from it. ${compiled.error}`);
    // They may name a control by its text.
    const warnings = compiled.warnings.length ? [`Warnings:\n${asWebsiteData(compiled.warnings)}`] : [];
    return [`Workflow id: ${folder.id}`, this.review(folder.id), ...warnings, NEXT_STEPS].join("\n");
  }

  /** The steps in plain words and the file they are in. */
  review(id: string): string {
    const { folder, workflow } = this.find(id);
    const limit = limitOf(folder);
    const items = limit === undefined ? "" : `\nIt stops after ${limit} Items.`;
    return `Steps (quoted names are the website's):\n${describeWorkflow(workflow)}${items}\nWorkflow file: ${folder.workflowFile}`;
  }

  /** The markup an agent chooses selectors from. */
  async compareEntries(id: string, signal: AbortSignal): Promise<string> {
    const { folder } = this.findMarked(id);
    const comparison = await compareEntries(folder, { signal, headless: this.opts.headless });
    if (comparison.status === "visit-failed" || comparison.status === "refused-by-website") {
      throw new Refusal(noteWindow(comparison, describeVisitFailure(comparison)));
    }
    return noteWindow(comparison, describeComparison(folder.recording(), comparison));
  }

  /** Checks the agent's selectors, and keeps them in the Workflow only when the marked values come back. */
  async proposeSelectors(id: string, { proposal, confirmed, signal }: ProposalToCheck): Promise<string> {
    const { folder } = this.findMarked(id);
    const outcome = await checkProposal(folder, proposal, { signal, confirmed, headless: this.opts.headless });
    if (outcome.status !== "accepted") {
      const isLast = isFailedProposal(outcome) && !proposalsLeft(folder);
      throw new Refusal(noteWindow(outcome, describeRefusal(outcome, isLast)));
    }
    return noteWindow(outcome, `${describeAccepted(outcome)}\n${sampleOf(outcome.replay.items)}`);
  }

  async watchReplay(id: string, signal: AbortSignal): Promise<string> {
    const { folder, workflow } = this.find(id);
    const opts = { ...replayOptions(folder, signal), watch: true };
    const replay = await replayRecording(folder, this.opts.headless ? { ...opts, headless: true } : opts);
    // The Replay may have dropped selectors that are out of date: the person approves the Workflow it left.
    this.watched.set(id, { version: hashWorkflow(replay.workflow ?? workflow), replay });
    const problem = selectorsProblem(folder, replay.workflow ?? workflow);
    const result = describeResult(folder, replay);
    return problem ? `The person cannot approve this yet. ${problem}\n${result}` : result;
  }

  /** Asks the person, showing them the Items of the Watch replay. The answer holds for this exact version only. */
  async requestApproval(id: string, signal: AbortSignal): Promise<boolean> {
    const { folder, workflow } = this.find(id);
    const watched = this.watched.get(id);
    const version = hashWorkflow(workflow);
    const problem = selectorsProblem(folder, workflow);
    if (problem) throw new Refusal(`The person is not asked to approve yet. ${problem}`);
    if (watched?.version !== version) throw new Refusal("Run the Watch replay first (watch_replay): the person approves what it collected.");
    if (!watched.replay.items.length) throw new Refusal("The Watch replay collected no Items, so there is nothing to approve.");
    if (!watched.replay.ok) {
      const advice = isMadeByAgent(folder) ? "Choose other selectors with propose_selectors, or record it again." : "Record it again.";
      throw new Refusal(`The Watch replay did not give the marked values, so this Workflow is not ready for approval. ${advice}`);
    }
    const { replay } = watched;
    const question = { kind: "workflow" as const, recording: folder.recording(), replay, findings: findingsToApprove(folder, replay) };
    if (!(await this.opts.person.approves(question, signal))) return false;
    if (hashWorkflow(this.find(id).workflow) !== version) {
      throw new Refusal("The Workflow changed while the person was deciding, so the approval does not count.");
    }
    folder.saveApproval(workflow);
    return true;
  }

  /** Tests the approved version hidden, as a scheduled Replay runs. */
  async unattendedTest(id: string, signal: AbortSignal): Promise<string> {
    const { folder } = this.approved(id);
    const test = await runUnattendedTest(folder, { ...replayOptions(folder, signal), savedWorkflow: true });
    const advice = test.ok ? "" : "\nIt worked in the Watch replay, so this website may refuse hidden browsers. Tell the person.";
    return `${test.ok ? "The Unattended test passed." : "The Unattended test failed."}\n${describeResult(folder, test)}${advice}`;
  }

  /** Collects the data again with an approved Workflow: no agent decides anything. */
  async run(id: string, signal: AbortSignal): Promise<string> {
    const { folder } = this.approved(id);
    if (!folder.unattendedTest()?.ok) throw new Refusal("This Workflow has not passed the Unattended test yet. Run that first.");
    return describeResult(folder, await replayRecording(folder, replayOptions(folder, signal)));
  }

  list(): string {
    const entries = listRecordings(this.opts.recordingsDir).filter((entry) => entry.workflow);
    if (!entries.length) return "There are no Workflows yet.";
    const lines = entries.slice(0, MAX_LISTED).map(({ id, folder, metadata, recording, replay, unattendedTest }) => {
      const asked = metadata?.agent?.asked ?? recording?.startUrl ?? metadata?.url ?? "";
      const states = [folder.isApproved() ? "approved" : "not approved", unattendedTest?.ok ? "tested" : "not tested"];
      if (replay) states.push(`last Replay ${replay.at.slice(0, 10)}: ${replay.records} Items`);
      return `- ${id}: ${JSON.stringify(asked)} (${states.join(", ")})`;
    });
    const more = entries.length > MAX_LISTED ? `\n… and ${entries.length - MAX_LISTED} older ones` : "";
    return `${lines.join("\n")}${more}`;
  }

  private findFolder(id: string): RecordingFolder {
    const folder = findRecording(this.opts.recordingsDir, id);
    if (!folder) throw new Refusal(`There is no Recording "${id}". Call list_workflows to see their ids.`);
    return folder;
  }

  private find(id: string): { folder: RecordingFolder; workflow: Workflow } {
    const folder = this.findFolder(id);
    const workflow = folder.workflow();
    if (workflow) return { folder, workflow };
    throw new Refusal(
      `The Recording "${id}" has no Workflow yet. Ask the person to run \`npm run wc -- replay "${folder.dir}"\`, which makes one, then try again.`,
    );
  }

  /** For choosing selectors: there is nothing to choose them for without a mark, with or without a Workflow. */
  private findMarked(id: string): { folder: RecordingFolder; workflow: Workflow } {
    const { list, fields } = this.findFolder(id).recording().annotations;
    if (!list && !fields.length) {
      throw new Refusal(`In the Recording "${id}" nothing was marked, so there are no selectors to choose. It has to be recorded again.`);
    }
    return this.find(id);
  }

  private approved(id: string): { folder: RecordingFolder; workflow: Workflow } {
    const found = this.find(id);
    if (found.folder.isApproved()) return found;
    throw new Refusal("The person has not approved this version of the Workflow. Run the Watch replay, then ask for their approval.");
  }
}

const isMadeByAgent = (folder: RecordingFolder): boolean => folder.metadata()?.agent !== undefined;

/**
 * Why this version cannot be approved because of its selectors. The recorder leaves its rules for tables out of a Recording
 * an agent makes, so that one needs an accepted Proposal; a person's needs one only after a Proposal for it has failed.
 */
function selectorsProblem(folder: RecordingFolder, workflow: Workflow): string | undefined {
  if (folder.isApproved()) return undefined;
  const needsProposal = isMadeByAgent(folder) ? !acceptedProposal(folder, workflow) : hasUnresolvedFailure(folder);
  return needsProposal ? describeNotAccepted(folder.proposal()) : undefined;
}

/** The Item limit the agent stated; none for a Recording a person made. */
const limitOf = (folder: RecordingFolder): number | undefined => folder.metadata()?.agent?.maxItems;

function replayOptions(folder: RecordingFolder, signal: AbortSignal): ReplayRecordingOptions {
  const maxItems = limitOf(folder);
  return maxItems === undefined ? { signal } : { signal, maxItems };
}

function describeResult(folder: RecordingFolder, replay: ReplaySummary): string {
  const lines = [quoteReplay(replay)];
  if (replay.items.length) lines.push(`All Items: ${folder.itemsFile}`, sampleOf(replay.items));
  return lines.join("\n");
}

function sampleOf(items: readonly Item[]): string {
  const sample = items.slice(0, SAMPLE_ITEMS).map((item) => JSON.stringify(item));
  return `The first ${sample.length}:\n${asWebsiteData(sample)}`;
}
