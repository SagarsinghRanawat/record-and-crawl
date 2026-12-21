/**
 * Check-ins: when the agent has done a number of page actions without getting closer to what the person asked for, the
 * program pauses it and asks the person, on the local page, whether it should go on. The person can stop it, or let it
 * go on with a note in their own words. The agent cannot skip this: it happens before the next page action.
 */
import { assertNever } from "@webcrawler/dsl";
import type { PageAction } from "./page-actions.js";
import type { References } from "./page-view.js";
import type { Person } from "./person.js";
import { Refusal } from "./refusal.js";

/** Page actions without progress before the person is asked. */
export const CHECK_IN_EVERY = 15;
/** The last actions shown to the person. */
const RECENT_SHOWN = 8;
const MAX_NAME_LENGTH = 80;

export interface CheckInOptions {
  person: Person;
  /** Default CHECK_IN_EVERY. */
  every?: number | undefined;
}

export class CheckIns {
  private sinceProgress = 0;
  private recent: string[] = [];
  /** What the person asked for, in their words, as the agent gave it. */
  private asked: string | undefined;

  constructor(private readonly opts: CheckInOptions) {}

  /** The agent says what the person asked for: shown to them at a check-in. */
  setGoal(asked: string | undefined): void {
    if (asked) this.asked = asked;
  }

  /** A step towards the data: a Recording started, a mark made, a Recording finished. */
  progress(): void {
    this.sinceProgress = 0;
  }

  /** A new request: nothing of the last one counts. */
  reset(): void {
    this.sinceProgress = 0;
    this.recent = [];
    this.asked = undefined;
  }

  /**
   * Before a page action: asks the person when it is time. Returns their note, if they wrote one; throws when they
   * stopped the agent, or when the question was withdrawn.
   */
  async before(at: { page: string; signal: AbortSignal }): Promise<string | undefined> {
    if (this.sinceProgress < (this.opts.every ?? CHECK_IN_EVERY)) return undefined;
    const answer = await this.opts.person.answers(
      { kind: "check-in", asked: this.asked ?? "(the agent did not say)", page: at.page, recent: this.recent.slice(-RECENT_SHOWN) },
      at.signal,
    );
    this.sinceProgress = 0;
    if (!answer.approved) {
      throw new Refusal("The person stopped you at a check-in: you were not getting closer to what they asked for. Ask them what they want now.");
    }
    return answer.note;
  }

  /** After a page action: what it was, in plain words, and where it left the window. */
  done(action: PageAction, references: References, page: string): void {
    this.sinceProgress += 1;
    this.recent.push(`${describe(action, references)}, then on ${page}`);
    this.recent = this.recent.slice(-RECENT_SHOWN);
  }
}

/** The person's note as the agent reads it: their words, quoted, and what to do with them. */
export const fromThePerson = (note: string): string =>
  `Paused before this action: the person looked at what you are doing and let you go on. They wrote, in their own words: ${JSON.stringify(note)}\nThe action was not done. Decide your next step with what they wrote.`;

function describe(action: PageAction, references: References): string {
  const name = (ref: string): string => {
    const { role, text } = references.element(ref);
    return `${role} ${JSON.stringify(text.trim().slice(0, MAX_NAME_LENGTH))}`;
  };
  switch (action.kind) {
    case "click":
      return `Clicked ${name(action.ref)}`;
    case "hover":
      return `Rested the pointer on ${name(action.ref)}`;
    case "type":
      return `Typed ${JSON.stringify(action.text)} into ${name(action.ref)}`;
    case "choose":
      return `Chose ${JSON.stringify(action.option)} in ${name(action.ref)}`;
    case "press":
      return `Pressed ${action.key}`;
    default:
      return assertNever(action);
  }
}
