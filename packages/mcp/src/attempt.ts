/**
 * An agent's attempt to make a Workflow for one request: it looks around in a window that records nothing, then records
 * one clean pass in a fresh window. The limits hold whatever the agent is told by a website or thinks up itself.
 */
import { createRecordingFolder, type RecordingFolder } from "@webcrawler/recordings";
import { bringWindowToFront, launchBrowser } from "@webcrawler/executor";
import { startRecording, websiteOf, type AgentMark, type AgentMarkResult, type RecordingSession } from "@webcrawler/recorder";
import type { Browser } from "playwright";
import { AgentWindow } from "./agent-window.js";
import { CheckIns, fromThePerson } from "./check-ins.js";
import type { PageAction } from "./page-actions.js";
import { References, type LookOptions } from "./page-view.js";
import type { Person } from "./person.js";
import { Refusal } from "./refusal.js";
import { AllowedWebsites } from "./website-guard.js";

export const MAX_ACTIONS = 60;
/** The first Recording and one more. */
export const MAX_RECORDINGS = 2;

export interface AttemptOptions {
  recordingsDir: string;
  person: Person;
  /** Hides the windows. For tests: a person watches the agent at work. */
  headless: boolean;
  /** Page actions without progress before the person is asked whether the agent is on track. Default CHECK_IN_EVERY. */
  checkInEvery?: number | undefined;
}

/** A mark as the agent asks for it: elements by reference. */
export type MarkRequest =
  | { kind: "list"; refs: [string, string] }
  | { kind: "field"; ref: string; field: string; read?: string | undefined; file?: boolean | undefined }
  | { kind: "nextPage"; ref: string };

interface Tries {
  actions: number;
  recordings: number;
}

type Work =
  | { phase: "exploring"; window: AgentWindow; browser: Browser }
  | { phase: "recording"; window: AgentWindow; session: RecordingSession; folder: RecordingFolder; hasOpenText: boolean; problem?: string };

export class Attempts {
  private work: Work | undefined;
  private websites: AllowedWebsites | undefined;
  private references = new References();
  /** Kept until a Workflow is approved, so starting again gives no new tries. */
  private tries: Tries = { actions: 0, recordings: 0 };
  private questions = new AbortController();
  private readonly checkIns: CheckIns;

  constructor(private readonly opts: AttemptOptions) {
    this.checkIns = new CheckIns({ person: opts.person, every: opts.checkInEvery });
  }

  /**
   * Opens a fresh window at an address of the website the person named. Nothing done there is recorded. Until this
   * request ends in an approved Workflow, another website needs the person's yes, or a page could send the agent there.
   */
  async explore(url: string, signal: AbortSignal, asked?: string): Promise<string> {
    this.checkIns.setGoal(asked);
    await this.close();
    const website = websiteOf(url);
    this.websites ??= this.websitesFrom(website);
    if (!(await this.websites.allows(website, { again: true }))) throw new Refusal(`The person did not allow ${website}.`);
    await this.checkTries(signal);
    const browser = await launchBrowser({ headless: this.opts.headless, args: ["--start-maximized"] });
    try {
      const context = await browser.newContext({ viewport: this.opts.headless ? { width: 1280, height: 800 } : null });
      const page = await context.newPage();
      const window = await AgentWindow.on(page, { websites: this.currentWebsites(), references: this.references });
      this.work = { phase: "exploring", window, browser };
      await window.open(url);
      if (!this.opts.headless) await bringWindowToFront(page);
      return await window.view.look();
    } catch (e) {
      this.work = undefined;
      await browser.close();
      throw e;
    }
  }

  look(opts: LookOptions): Promise<string> {
    return this.current().window.view.look(opts);
  }

  screenshot(): Promise<Buffer> {
    return this.current().window.page.screenshot({ type: "jpeg", quality: 70, scale: "css" });
  }

  async act(action: PageAction, signal: AbortSignal): Promise<string> {
    const work = this.current();
    const { tries } = this;
    if (work.phase === "recording" && action.kind === "press") throw new Refusal("The recorder does not save this key, so a Replay would miss it.");
    if (tries.actions >= MAX_ACTIONS) throw new Refusal(outOfTries(`all ${MAX_ACTIONS} page actions are used`));
    const note = await this.checkInBefore(work, signal);
    if (note) return fromThePerson(note);
    tries.actions += 1;
    const { report, problem } = await work.window.act(action);
    this.checkIns.done(action, this.references, work.window.page.url());
    if (work.phase === "recording") {
      work.hasOpenText = action.kind === "type" && !action.enter;
      if (problem) work.problem = problem;
    }
    const spoiled = problem && work.phase === "recording" ? " This Recording now holds that step, so start it again." : "";
    return [problem && `${problem}${spoiled}`, report, `(${MAX_ACTIONS - tries.actions} page actions left)`].filter(Boolean).join("\n\n");
  }

  /** Closes what is open and records from `url` in a fresh window, without cookies, as a Replay starts. */
  async startRecording(start: { url: string; asked: string; maxItems: number }): Promise<string> {
    const websites = this.currentWebsites();
    const { tries } = this;
    if (!websites.has(websiteOf(start.url))) throw new Refusal(`Start on ${websites.home}, the website the person named.`);
    if (tries.recordings >= MAX_RECORDINGS) throw new Refusal(outOfTries("the Recording and its one repeat are used"));
    await this.close();
    tries.recordings += 1;
    const { url, asked, maxItems } = start;
    this.checkIns.setGoal(asked);
    this.checkIns.progress();
    const folder = createRecordingFolder(this.opts.recordingsDir, { url, schema: "custom", agent: { asked, maxItems } });
    const session = await startRecording({
      url,
      outDir: folder.dir,
      headless: this.opts.headless,
      approveOtherWebsite: ({ to }) => websites.allows(to),
    });
    const window = await AgentWindow.on(session.page, { websites, references: this.references });
    this.work = { phase: "recording", window, session, folder, hasOpenText: false };
    if (!websites.has(websiteOf(session.page.url()))) {
      await this.close();
      throw new Refusal(`${url} sent the window to another website (${websiteOf(session.page.url())}). Explore that first, so the person can allow it.`);
    }
    return `Recording. Every action from here on is a step of the Workflow.\n${await window.view.look()}`;
  }

  async mark(request: MarkRequest): Promise<AgentMarkResult> {
    const work = this.recording();
    await commitText(work);
    const result = await work.session.mark(await toAgentMark(work.window, request));
    if (result.ok) this.checkIns.progress();
    return result;
  }

  /** Saves the Recording as finished, and returns its folder. */
  async finish(): Promise<RecordingFolder> {
    const work = this.recording();
    if (work.problem) throw new Refusal(`This Recording cannot be replayed. ${work.problem} Start the Recording again.`);
    const { annotations } = await work.session.current();
    if (!annotations.fields.length) throw new Refusal("No Field is marked yet, so there is nothing to collect.");
    await commitText(work);
    this.work = undefined;
    this.checkIns.progress();
    await work.session.finish();
    return work.folder;
  }

  /** The person approved the Workflow: what comes next is a new request, on any website. */
  complete(): void {
    this.websites = undefined;
    this.references = new References();
    this.tries = { actions: 0, recordings: 0 };
    this.checkIns.reset();
  }

  /** Takes back a question the person has not answered, such as when they stop the agent. */
  withdrawQuestions(): void {
    this.questions.abort();
    this.questions = new AbortController();
    if (this.websites) this.websites = this.websitesFrom(this.websites.home);
  }

  /** Closes the window. A Recording that was not finished is kept as stopped early. */
  async close(): Promise<void> {
    const { work } = this;
    this.work = undefined;
    if (work?.phase === "exploring") await work.browser.close();
    if (work?.phase === "recording") await work.session.stop();
  }

  /** Asks the person whether the agent is on track, when it is time; stopping closes the window. */
  private async checkInBefore(work: Work, signal: AbortSignal): Promise<string | undefined> {
    try {
      return await this.checkIns.before({ page: work.window.page.url(), signal: AbortSignal.any([signal, this.questions.signal]) });
    } catch (e) {
      if (e instanceof Refusal) await this.close();
      throw e;
    }
  }

  private websitesFrom(home: string): AllowedWebsites {
    return new AllowedWebsites(home, (move) => this.opts.person.approves({ kind: "other-website", ...move }, this.questions.signal));
  }

  private async checkTries(signal: AbortSignal): Promise<void> {
    if (this.tries.actions < MAX_ACTIONS && this.tries.recordings < MAX_RECORDINGS) return;
    const { home } = this.currentWebsites();
    if (!(await this.opts.person.approves({ kind: "more-tries", website: home }, signal))) {
      throw new Refusal("The person did not let you go on with this website. Ask them what they want to do.");
    }
    this.tries = { actions: 0, recordings: 0 };
  }

  private current(): Work {
    if (this.work?.window.page.isClosed()) {
      this.work = undefined;
      throw new Refusal("The window was closed. Ask the person whether to go on, then start exploring again.");
    }
    if (!this.work) throw new Refusal("No window is open. Start with explore.");
    return this.work;
  }

  private recording(): Extract<Work, { phase: "recording" }> {
    const work = this.current();
    if (work.phase !== "recording") throw new Refusal("Nothing is being recorded: this window is for looking around. Call start_recording first.");
    return work;
  }

  private currentWebsites(): AllowedWebsites {
    if (!this.websites) throw new Refusal("Start with explore, at the address the person named.");
    return this.websites;
  }
}

const outOfTries = (why: string): string =>
  `Stop here: ${why}. Tell the person what got in the way. If they want you to go on, call explore again: they are then asked to allow it.`;

/** Typed text counts once the text box loses the focus; pressing Tab does that as a person would. */
async function commitText(work: Extract<Work, { phase: "recording" }>): Promise<void> {
  if (!work.hasOpenText) return;
  work.hasOpenText = false;
  await work.window.page.keyboard.press("Tab");
  await work.window.view.look();
}

async function toAgentMark(window: AgentWindow, request: MarkRequest): Promise<AgentMark> {
  const selectorOf = async (ref: string) => (await window.view.element(ref)).selector;
  if (request.kind === "list") return { kind: "list", targets: [await selectorOf(request.refs[0]), await selectorOf(request.refs[1])] };
  const target = await selectorOf(request.ref);
  if (request.kind === "nextPage") return { kind: "nextPage", target };
  const mark: AgentMark = { kind: "field", target, field: request.field };
  if (request.read !== undefined) mark.read = request.read;
  if (request.file !== undefined) mark.file = request.file;
  return mark;
}
