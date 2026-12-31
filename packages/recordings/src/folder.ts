/**
 * The Recording folder: the one module that knows how a Recording folder is laid out and named.
 *
 *   bundle.json          the Recording (recording.ts)
 *   meta.json            what the person gave when starting it: address, market, source, Field schema
 *   flow.draft.json      the Workflow made from the Recording
 *   check.json           the result of the Unattended test
 *   replay.json          the result of the last Replay
 *   approval.json        the person's approval of one exact version of the Workflow
 *   proposal.json        which exact version of the Workflow has the selectors of an accepted Proposal, how many Proposals
 *                        have failed since, and what the agent was asked
 *   records.json         the Items of the last Unattended test or Replay
 *   snapshots/NNNN.html  trimmed page at each action
 *   screenshots/NNNN.png page right after each action
 *   network.har          all network traffic
 *   trace.zip            Playwright trace (open with `npx playwright show-trace`)
 *
 * The file names and keys on disk keep their old names (see the glossary rename, stage 3).
 * New folders are named `<market>-<source>-<time>`. Folders the CLI named `<host>-<time>` before that still open and
 * list. Every file is checked against its format when read and when written: a corrupt file is reported, never
 * silently skipped, and a write that does not match its format is refused.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { basename, dirname, join, resolve } from "node:path";
import { FIELD_SCHEMAS, formatIssues, validateWorkflow, validateRequestIdentity, type Workflow, type RequestIdentity } from "@webcrawler/dsl";
import type { EntryFinding } from "@webcrawler/executor";
import { z } from "zod";
import { Recording } from "./recording.js";

/** Market used when the person gives none: ISO "user-assigned", never a real country. */
export const PLACEHOLDER_MARKET = "ZZ";

/** What the person gave when starting a Recording. */
export const RecordingMetadata = z.object({
  url: z.string(),
  /** Market: ISO 3166-1 alpha-2, upper case. The on-disk key keeps its old name. */
  country: z.string().regex(/^[A-Z]{2}$/),
  source: z.string(),
  schema: z.enum(FIELD_SCHEMAS),
  createdAt: z.string(),
  /** Present when an agent made the Recording for a person. Never copied into the Workflow. */
  agent: z
    .object({
      /** What the person asked for, in their words. */
      asked: z.string(),
      /** The Item limit the agent stated before it started. */
      maxItems: z.int().min(1),
    })
    .optional(),
});
export type RecordingMetadata = z.infer<typeof RecordingMetadata>;

/** The result of the Unattended test made straight after the Recording. `records` is the number of Items found. */
export const UnattendedTestResult = z.object({
  ok: z.boolean(),
  records: z.int().min(0),
  pages: z.int().min(0),
  /** It stopped at its Item limit, so there may be more. */
  capped: z.boolean(),
  /** Why it failed, in plain words. */
  error: z.string().optional(),
  warnings: z.array(z.string()),
});
export type UnattendedTestResult = z.infer<typeof UnattendedTestResult>;

/** The result of the last Replay. `records` is the number of Items found. */
export const ReplayResult = z.object({
  records: z.int().min(0),
  pages: z.int().min(0),
  /** Why it stopped, in plain words. */
  ended: z.string().optional(),
  /** Plain-word warnings, such as no Items extracted. */
  warnings: z.array(z.string()).optional(),
  durationMs: z.number().min(0),
  /** The Items matched the values the person marked. */
  goldenOk: z.boolean(),
  at: z.string(),
});
export type ReplayResult = z.infer<typeof ReplayResult>;

/** Names one exact version of the Workflow, and when something was decided about it. */
const VersionStamp = z.object({ workflowHash: z.string(), at: z.string() });
type VersionStamp = z.infer<typeof VersionStamp>;

/** The person's approval. It holds for one exact version of the Workflow: any change to it needs a new approval. */
export const Approval = VersionStamp;
export type Approval = VersionStamp;

const counts = { count: z.int().min(0), of: z.int().min(1) };
const SavedFinding: z.ZodType<EntryFinding> = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("empty-field"), field: z.string(), ...counts }),
  z.object({ kind: z.literal("other-part"), field: z.string(), ...counts }),
  z.object({ kind: z.literal("outside-list"), ...counts }),
]);

/** What became of the agent's Proposals (proposal.ts). It holds nothing from the website. */
export const ProposalRecord = z.object({
  /** The accepted one. Its selectors are in the Workflow; this says in which exact version, and what the agent confirmed. */
  accepted: VersionStamp.extend({ confirmed: z.array(SavedFinding).default([]) }).optional(),
  /** What the agent was asked last, and the version the Workflow would have with the selectors it was asked about. */
  asked: VersionStamp.extend({
    findings: z.array(SavedFinding),
    /** A Proposal was turned down after the question, which can still be answered. */
    hasFailedSince: z.boolean().default(false),
  }).optional(),
  /** How many the check has turned down since the accepted one. A question is not one of them. */
  failed: z.int().min(0).default(0),
});
export type ProposalRecord = z.infer<typeof ProposalRecord>;

/** Tells one version of a Workflow from any other. */
export const hashWorkflow = (workflow: Workflow): string => createHash("sha256").update(JSON.stringify(workflow)).digest("hex");

/** One Item: Field key → value. */
export const Item = z.record(z.string(), z.string().nullable());
export type Item = z.infer<typeof Item>;

/** A file in a Recording folder that cannot be read, or a value that does not match the format of its file. */
export class RecordingFolderError extends Error {
  override name = "RecordingFolderError";
  constructor(
    /** The file, relative to the Recording folder. */
    readonly file: string,
    message: string,
  ) {
    super(message);
  }
}

export interface RecordingFolder {
  /** The folder's name. */
  readonly id: string;
  /** Its absolute path. */
  readonly dir: string;
  /** Absolute paths of the two files a person may want to open. */
  readonly workflowFile: string;
  readonly itemsFile: string;
  /** True once a Recording has been saved in it. */
  hasRecording(): boolean;

  // Each reader returns undefined (or no Items) when its file does not exist yet, and throws a RecordingFolderError
  // when the file is corrupt. Each writer throws a RecordingFolderError, and leaves the file as it was, when the
  // value does not match the file's format.

  /** The Recording. */
  recording(): Recording;
  saveRecording(recording: Recording): void;
  /** What the person gave when starting it; undefined for folders made before metadata was kept. */
  metadata(): RecordingMetadata | undefined;
  /** The Workflow made from the Recording. */
  workflow(): Workflow | undefined;
  /** Saves a Workflow that passes validation, and returns it as saved. */
  saveWorkflow(workflow: unknown): Workflow;
  /**
   * The Request identity every Replay sends. The rule: when the folder has a Workflow, its copy is the answer (even if
   * it has none, and whatever the Recording's copy says); only when the folder has no Workflow at all does the
   * Recording's copy answer, because the next compile puts that copy in the Workflow. A corrupt Workflow file throws.
   */
  requestIdentity(): RequestIdentity | undefined;
  /**
   * Sets the Request identity (undefined removes it) in both the Workflow and the Recording, so a recompile keeps it.
   * Both are checked before either is written: an identity the Workflow validator refuses (passwords, cookies, a
   * User-Agent given as a header) throws a RecordingFolderError and leaves both files as they were.
   */
  setRequestIdentity(identity: RequestIdentity | undefined): void;
  unattendedTest(): UnattendedTestResult | undefined;
  saveUnattendedTest(result: UnattendedTestResult): void;
  replay(): ReplayResult | undefined;
  saveReplay(result: ReplayResult): void;
  /** True when the person has approved the Workflow exactly as it is now. */
  isApproved(): boolean;
  /** Keeps the person's approval of `workflow`. */
  saveApproval(workflow: Workflow): void;
  /** The accepted Proposal and the last question. Each may be of another version of the Workflow than the saved one. */
  proposal(): ProposalRecord | undefined;
  /** Keeps that `workflow` has the selectors of an accepted Proposal, and what the agent confirmed. Ends the question, and
   *  counts the failed ones from zero again. */
  saveAcceptedProposal(workflow: Workflow, confirmed: EntryFinding[]): void;
  /** Keeps what the agent is asked about `proposed`, a Workflow that is not saved. */
  saveProposalQuestion(proposed: Workflow, findings: EntryFinding[]): void;
  /** Keeps that `workflow`, a new version with the same proposed selectors, is the accepted one now. */
  moveAcceptedProposal(workflow: Workflow): void;
  /** Counts one more Proposal the check turned down. */
  saveFailedProposal(): void;
  /** The Items of the last Unattended test or Replay. */
  items(): Item[];
  saveItems(items: Item[]): void;

  // ── Captures made while recording ──
  /** Makes the folder and its capture folders. */
  prepareForCapture(): void;
  /** Saves the page at action `seq`; returns the path the Recording stores. */
  saveSnapshot(seq: number, html: string): string;
  /** Where the screenshot of action `seq` goes. */
  screenshot(seq: number): Capture;
  /** Where the network log goes. */
  readonly har: Capture;
  /** Where the Playwright trace goes. */
  readonly trace: Capture;
}

export interface Capture {
  /** Relative to the Recording folder: what the Recording stores. */
  path: string;
  /** Absolute: where the browser writes it. */
  file: string;
}

/** A file's format: parses a value, or says in plain words why it does not fit. */
type Format<T> = (value: unknown) => { ok: true; value: T } | { ok: false; problem: string };

const fromSchema =
  <T>(schema: z.ZodType<T>): Format<T> =>
  (value) => {
    const parsed = schema.safeParse(value);
    if (parsed.success) return { ok: true, value: parsed.data };
    const problem = parsed.error.issues
      .slice(0, 3)
      .map((i) => `${i.path.join(".") || "(top)"}: ${i.message}`)
      .join("; ");
    return { ok: false, problem };
  };

const workflowFormat: Format<Workflow> = (value) => {
  const result = validateWorkflow(value);
  return result.ok ? { ok: true, value: result.workflow } : { ok: false, problem: formatIssues(result.issues.slice(0, 3)).replace(/\n/g, "; ") };
};

const FILES = {
  recording: { name: "bundle.json", format: fromSchema(Recording) },
  metadata: { name: "meta.json", format: fromSchema(RecordingMetadata) },
  workflow: { name: "flow.draft.json", format: workflowFormat },
  unattendedTest: { name: "check.json", format: fromSchema(UnattendedTestResult) },
  replay: { name: "replay.json", format: fromSchema(ReplayResult) },
  approval: { name: "approval.json", format: fromSchema(Approval) },
  proposal: { name: "proposal.json", format: fromSchema(ProposalRecord) },
  items: { name: "records.json", format: fromSchema(z.array(Item)) },
};
type FileSpec<T> = { name: string; format: Format<T> };

const pad = (n: number) => String(n).padStart(4, "0");
const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40)
    .replace(/-$/, "") || "recording";
const stamp = (at: Date) => at.toISOString().slice(0, 19).replace(/[:T]/g, "-");

export interface NewRecording {
  /** The address the Recording starts at. */
  url: string;
  /** Two-letter market code. Default: the placeholder market. */
  market?: string | undefined;
  /** Source name. Default: the site's host. */
  source?: string | undefined;
  schema: RecordingMetadata["schema"];
  /** Default: now. */
  at?: Date;
  /** Given when an agent makes the Recording for a person. */
  agent?: RecordingMetadata["agent"];
}

/** Makes a new Recording folder in `root`, named `<market>-<source>-<time>`, and saves its metadata. */
export function createRecordingFolder(root: string, opts: NewRecording): RecordingFolder {
  const at = opts.at ?? new Date();
  const country = (opts.market?.trim() || PLACEHOLDER_MARKET).toUpperCase();
  const source = opts.source?.trim() || new URL(opts.url).hostname.replace(/^www\./, "");
  const folder = openRecordingFolder(join(resolve(root), `${country.toLowerCase()}-${slug(source)}-${stamp(at)}`));
  folder.prepareForCapture();
  const metadata: RecordingMetadata = { url: opts.url, country, source, schema: opts.schema, createdAt: at.toISOString() };
  if (opts.agent) metadata.agent = opts.agent;
  save(folder.dir, FILES.metadata, metadata);
  return folder;
}

/** The file in the folder at `abs`, or undefined when it is not there. */
function readOptional<T>(abs: string, spec: FileSpec<T>): T | undefined {
  return existsSync(join(abs, spec.name)) ? read(abs, spec) : undefined;
}

/** The Workflow's Request identity when there is a Workflow, otherwise the Recording's. */
function readRequestIdentity(abs: string): RequestIdentity | undefined {
  const workflow = readOptional(abs, FILES.workflow);
  return workflow ? workflow.request : read(abs, FILES.recording).request;
}

/** `value` with its Request identity replaced, or removed when there is none. */
function withIdentity<T extends { request?: RequestIdentity | undefined }>(value: T, identity: RequestIdentity | undefined): T {
  const edited = { ...value };
  if (identity) edited.request = identity;
  else delete edited.request;
  return edited;
}

/** Sets (or with undefined removes) the Request identity in the Workflow, if there is one, and in the Recording. */
function saveRequestIdentity(abs: string, identity: RequestIdentity | undefined): void {
  if (identity) {
    const checked = validateRequestIdentity(identity);
    if (!checked.ok) throw notSaved(FILES.workflow, formatIssues(checked.issues.slice(0, 3)).replace(/\n/g, "; "));
  }
  const workflow = readOptional(abs, FILES.workflow);
  const edited = workflow && check(FILES.workflow, withIdentity(workflow, identity));
  const recording = check(FILES.recording, withIdentity(read(abs, FILES.recording), identity));
  // Replays read the Workflow, so it goes first.
  if (edited) write(abs, FILES.workflow, edited);
  write(abs, FILES.recording, recording);
}

function isApproved(abs: string): boolean {
  const workflow = readOptional(abs, FILES.workflow);
  return !!workflow && readOptional(abs, FILES.approval)?.workflowHash === hashWorkflow(workflow);
}

const stampOf = (workflow: Workflow): VersionStamp => ({ workflowHash: hashWorkflow(workflow), at: new Date().toISOString() });

type ProposalFile = Pick<
  RecordingFolder,
  "proposal" | "saveAcceptedProposal" | "moveAcceptedProposal" | "saveProposalQuestion" | "saveFailedProposal"
>;

function proposalFile(abs: string): ProposalFile {
  const read = () => readOptional(abs, FILES.proposal);
  const write = (record: ProposalRecord) => void save(abs, FILES.proposal, record);
  return {
    proposal: read,
    saveAcceptedProposal: (workflow, confirmed) => write({ accepted: { ...stampOf(workflow), confirmed }, failed: 0 }),
    moveAcceptedProposal: (workflow) => {
      const record = read();
      if (record?.accepted) write({ ...record, accepted: { ...record.accepted, ...stampOf(workflow) } });
    },
    saveProposalQuestion: (proposed, findings) =>
      write({ failed: 0, ...read(), asked: { ...stampOf(proposed), findings, hasFailedSince: false } }),
    saveFailedProposal: () => {
      const record = read();
      const asked = record?.asked && { ...record.asked, hasFailedSince: true };
      write({ ...record, asked, failed: (record?.failed ?? 0) + 1 });
    },
  };
}

function makeCaptureFolders(abs: string): void {
  mkdirSync(join(abs, "snapshots"), { recursive: true });
  mkdirSync(join(abs, "screenshots"), { recursive: true });
}

/** The Recording folder at `dir`. Nothing is read until asked for. */
export function openRecordingFolder(dir: string): RecordingFolder {
  const abs = resolve(dir);
  const capture = (path: string): Capture => ({ path, file: join(abs, path) });
  const optional = <T>(spec: FileSpec<T>): T | undefined => readOptional(abs, spec);
  return {
    id: basename(abs),
    dir: abs,
    workflowFile: join(abs, FILES.workflow.name),
    itemsFile: join(abs, FILES.items.name),
    hasRecording: () => existsSync(join(abs, FILES.recording.name)),
    recording: () => read(abs, FILES.recording),
    saveRecording: (recording) => void save(abs, FILES.recording, recording),
    metadata: () => optional(FILES.metadata),
    workflow: () => optional(FILES.workflow),
    saveWorkflow: (workflow) => save(abs, FILES.workflow, workflow),
    requestIdentity: () => readRequestIdentity(abs),
    setRequestIdentity: (identity) => saveRequestIdentity(abs, identity),
    unattendedTest: () => optional(FILES.unattendedTest),
    saveUnattendedTest: (result) => void save(abs, FILES.unattendedTest, result),
    replay: () => optional(FILES.replay),
    saveReplay: (result) => void save(abs, FILES.replay, result),
    isApproved: () => isApproved(abs),
    saveApproval: (workflow) => void save(abs, FILES.approval, stampOf(workflow)),
    ...proposalFile(abs),
    items: () => optional(FILES.items) ?? [],
    saveItems: (items) => void save(abs, FILES.items, items),
    prepareForCapture: () => makeCaptureFolders(abs),
    saveSnapshot(seq, html) {
      const snapshot = capture(`snapshots/${pad(seq)}.html`);
      writeFileSync(snapshot.file, html);
      return snapshot.path;
    },
    screenshot: (seq) => capture(`screenshots/${pad(seq)}.png`),
    har: capture("network.har"),
    trace: capture("trace.zip"),
  };
}

/** One Recording folder found by `listRecordings`, with what could be read from it. */
export interface RecordingEntry {
  id: string;
  folder: RecordingFolder;
  /** Undefined when the Recording file is corrupt (see problems). */
  recording?: Recording;
  metadata?: RecordingMetadata;
  workflow?: Workflow;
  unattendedTest?: UnattendedTestResult;
  replay?: ReplayResult;
  /** The Request identity, as `RecordingFolder.requestIdentity` gives it. */
  request?: RequestIdentity;
  /** Files that could not be read, in plain words. Empty when all is well. */
  problems: string[];
}

/** Folder names a Recording folder can have: the CLI's old `<host>-<time>` names match too. */
const FOLDER_NAME = /^[a-z0-9][a-z0-9-]*$/i;

/** A listed folder as last read, with the state of its files on disk at that time. */
interface Listed {
  entry: RecordingEntry;
  createdAt: string;
  /** Size and change time of each file the listing reads. */
  files: string;
}

/**
 * What `listRecordings` last read, by root and then folder name. A folder is read again only when one of the files
 * the listing reads changed on disk, or this module wrote to it.
 */
const listed = new Map<string, Map<string, Listed>>();

const LISTED_FILES = [FILES.recording, FILES.metadata, FILES.workflow, FILES.unattendedTest, FILES.replay].map((f) => f.name);

/** The state on disk of the files the listing reads: changes when any of them is written, added or removed. */
function fileState(dir: string): string {
  return LISTED_FILES.map((name) => {
    const stat = statSync(join(dir, name), { bigint: true, throwIfNoEntry: false });
    return stat ? `${stat.size}@${stat.mtimeNs}` : "-";
  }).join(" ");
}

/** Makes the next listing read the folder at `dir` again. */
function forget(dir: string): void {
  listed.get(dirname(dir))?.delete(basename(dir));
}

/**
 * Every Recording folder in `root` (a folder holding a Recording file), newest first. A folder whose files have not
 * changed since the last listing is not read again: its entry is the same object as before. Folders added or deleted
 * by hand appear or disappear on the next listing.
 */
export function listRecordings(root: string): RecordingEntry[] {
  const dir = resolve(root);
  if (!existsSync(dir)) {
    listed.delete(dir);
    return [];
  }
  const before = listed.get(dir) ?? new Map<string, Listed>();
  const now = new Map<string, Listed>();
  for (const name of readdirSync(dir)) {
    const folder = findRecording(dir, name);
    if (!folder) continue;
    const files = fileState(folder.dir);
    const known = before.get(name);
    now.set(name, known?.files === files ? known : { ...readEntry(name, folder), files });
  }
  listed.set(dir, now);
  return [...now.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map((e) => e.entry);
}

/** Reads what the listing shows of one folder; a file that cannot be read becomes a problem, never an error. */
function readEntry(name: string, folder: RecordingFolder): Omit<Listed, "files"> {
  const entry: RecordingEntry = { id: name, folder, problems: [] };
  const attempt = <T>(read: () => T): T | undefined => {
    try {
      return read();
    } catch (e) {
      entry.problems.push((e as Error).message);
      return undefined;
    }
  };
  const recording = attempt(folder.recording);
  const metadata = attempt(folder.metadata);
  const workflow = attempt(folder.workflow);
  const unattendedTest = attempt(folder.unattendedTest);
  const replay = attempt(folder.replay);
  if (recording) entry.recording = recording;
  if (metadata) entry.metadata = metadata;
  if (workflow) entry.workflow = workflow;
  if (unattendedTest) entry.unattendedTest = unattendedTest;
  if (replay) entry.replay = replay;
  // The rule of requestIdentity(), from what was read above: a corrupt Workflow gives none.
  const request = existsSync(join(folder.dir, FILES.workflow.name)) ? workflow?.request : recording?.request;
  if (request) entry.request = request;
  return { entry, createdAt: metadata?.createdAt ?? recording?.createdAt ?? "" };
}

/** The Recording folder called `id` in `root`; undefined if `id` is not a folder name or holds no Recording. */
export function findRecording(root: string, id: string): RecordingFolder | undefined {
  if (!FOLDER_NAME.test(id)) return undefined;
  const folder = openRecordingFolder(join(resolve(root), id));
  return folder.hasRecording() ? folder : undefined;
}

// ── Checked reads and writes ────────────────────────────────────────────────

function read<T>(dir: string, spec: FileSpec<T>): T {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(join(dir, spec.name), "utf8"));
  } catch (e) {
    throw new RecordingFolderError(spec.name, `${spec.name} in ${basename(dir)} cannot be read: ${(e as Error).message}`);
  }
  const parsed = spec.format(raw);
  if (!parsed.ok) throw new RecordingFolderError(spec.name, `${spec.name} in ${basename(dir)} does not match its format: ${parsed.problem}`);
  return parsed.value;
}

function save<T>(dir: string, spec: FileSpec<T>, value: unknown): T {
  const checked = check(spec, value);
  write(dir, spec, checked);
  return checked;
}

/** `value` as its file would hold it; throws a RecordingFolderError when it does not match the file's format. */
function check<T>(spec: FileSpec<T>, value: unknown): T {
  const parsed = spec.format(value);
  if (!parsed.ok) throw notSaved(spec, parsed.problem);
  return parsed.value;
}

function write<T>(dir: string, spec: FileSpec<T>, value: T): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, spec.name), JSON.stringify(value, null, 2) + "\n");
  // Two quick writes of the same size can leave the file's change time as it was, so the listing is told directly.
  forget(dir);
}

const notSaved = (spec: FileSpec<unknown>, problem: string) =>
  new RecordingFolderError(spec.name, `Not saved: ${spec.name} would not match its format: ${problem}`);
