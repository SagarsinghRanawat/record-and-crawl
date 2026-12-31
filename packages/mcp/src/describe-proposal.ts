/** What came of comparing entries and of checking a Proposal, in words the agent can act on. */
import { assertNever } from "@webcrawler/dsl";
import {
  MAX_FAILED_PROPOSALS,
  MAX_MARKUP,
  type EntriesComparison,
  type MarkedMarkup,
  type ProposalOutcome,
  type ProposalRecord,
  type Recording,
} from "@webcrawler/recordings";
import { describeFinding } from "./describe-finding.js";
import { quoteReplay } from "./describe-replay.js";
import { asWebsiteData, MAX_QUOTE, withinSize } from "./website-data.js";

type Accepted = Extract<ProposalOutcome, { status: "accepted" }>;
type Refused = Exclude<ProposalOutcome, Accepted>;
type FieldMarkup = MarkedMarkup["fields"][number];
type Around = FieldMarkup["places"][number]["around"];
type ListMarkup = NonNullable<MarkedMarkup["list"]>;
type Compared = Extract<EntriesComparison, { status: "compared" }>;
type Visit = Compared["visits"][number];

const UNCHANGED = "The Workflow stays as it was.";
const TRY_AGAIN = "Try again; if a window opens for it, ask the person to leave it open. If it goes wrong once more, tell them.";
const STOP =
  "No more proposals are accepted for this Recording. Stop, and tell the person what you tried and that they can record again or show the steps themselves.";
const LAST_FAILED =
  "Your last proposal failed. This Workflow has the automatic selectors, not ones you proposed. Get a proposal accepted, or tell the person that none was.";
const NO_MORE = `${MAX_FAILED_PROPOSALS} proposals have failed. ${STOP}`;
const WINDOW_OPENED =
  "The website refused the hidden browser, so this was tried again in a window that opened on the person's computer. Let them know.";

type NotCompared = Exclude<EntriesComparison, Compared>;

/** The answer, after what the person should hear when a window opened on their computer. */
export const noteWindow = ({ openedWindow }: { openedWindow?: true }, answer: string): string =>
  openedWindow ? `${WINDOW_OPENED}\n${answer}` : answer;

export function describeVisitFailure({ status, error }: NotCompared): string {
  const what =
    status === "refused-by-website"
      ? "The website refused the visit, so there is nothing to compare."
      : `The visit did not get to the entries, so there is nothing to compare. ${TRY_AGAIN}`;
  return `${what}\n${asWebsiteData([`problem: ${error}`])}`;
}

export function describeComparison(recording: Recording, { visits }: Compared): string {
  const recorded = asWebsiteData(withinSize(recordingLines(recording), MAX_QUOTE / 3));
  const room = (MAX_QUOTE - recorded.length) / visits.length;
  const [first, second] = visits;
  return [
    `Scripts and styles are left out. Long texts and attributes are shortened, an element is cut after at most ${MAX_MARKUP} characters, and all the quotes together after ${MAX_QUOTE}; a note stands where that happened.`,
    "The page was visited twice, each time in a fresh session. A name that differs cannot be used, but two visits with the same id do not prove that it is stable.",
    ...(recording.annotations.list ? ["The entries are all elements of the same kind beside each other, so a heading can be among them."] : []),
    "What the Recording has. Its List selectors were made by the recorder while recording: an older, third sighting of the names, not a proposal.",
    recorded,
    ...visitLines(first, { name: "First visit", room }),
    ...visitLines(second, { name: "Second visit", room }),
  ].join("\n");
}

const recordingLines = (recording: Recording): string[] => [
  ...readsLines(recording),
  ...markedLines(recording),
  ...(recording.annotations.list?.itemSelectors ?? []).map((selector) => `recorded List selector: ${JSON.stringify(selector)}`),
];

function visitLines({ url, markup }: Visit, { name, room }: { name: string; room: number }): string[] {
  const page = `page: ${url}`;
  if (!markup) {
    return [`${name}: the marked values are not on the page: the website may have changed since the Recording.`, asWebsiteData([page])];
  }
  const { list, fields } = markup;
  const lines = [page, ...(list ? listLines(list) : []), ...fields.flatMap(fieldLines)];
  return [`${name}: ${list ? howSure(list) : "what holds the marked values."}`, asWebsiteData(withinSize(lines, room))];
}

/** Whether these are the marked entries: the agent must not take a guess for a fact. */
function howSure({ fits, hasRecordedText, places }: ListMarkup): string {
  if (fits > 1) {
    return `Not decided: the marks fit ${fits} places on this page, and the Recording does not tell which one was marked. The first ${places.length} are shown. Work out which one is meant, and ask the person if you cannot.`;
  }
  if (hasRecordedText) return "The marked entries were found by their values and their whole text.";
  return "Only these entries hold the marked values, but their whole text is not as it was recorded. Check that they are the marked ones: another part of the page can hold the same values.";
}

/** What a Field reads stays as it was marked: a Proposal only says where. */
const readsLines = ({ annotations }: Recording): string[] =>
  annotations.fields.map(({ field, attribute, inItem }) => {
    const what = attribute ? `attribute ${JSON.stringify(attribute)}` : "text";
    return `Field ${field} reads: ${what}, ${inItem ? "in the entry" : "in the page"}`;
  });

const markedLines = ({ golden }: Recording): string[] => golden.map((values, i) => `marked values ${i + 1}: ${JSON.stringify(values)}`);

const aroundLines = ({ leftOut, tags }: Around): string[] => [
  ...(leftOut ? [`  (${leftOut} more elements further out left out)`] : []),
  ...tags.map(({ tag, place, of }) => `  ${tag} (child ${place} of ${of})`),
];

function listLines({ fits, places }: ListMarkup): string[] {
  const name = fits > 1 ? "possible entry" : "marked entry";
  return places.flatMap(({ around, count, fitting, others }, i) => [
    `${fits > 1 ? `place ${i + 1}, ` : ""}around the entries, from the outside in:`,
    ...aroundLines(around),
    ...fitting.map(({ place, markup }) => `${name}, ${place} of ${count}: ${markup}`),
    ...others.map(({ place, markup }) => `other entry, ${place} of ${count}: ${markup}`),
  ]);
}

function fieldLines({ name, count, places }: FieldMarkup): string[] {
  if (!count) return [`Field ${name}: its marked value is not on the page now`];
  return places.flatMap(({ around, markup }, i) => [
    `Field ${name}, place ${i + 1} of the ${count} with its value, around it from the outside in:`,
    ...aroundLines(around),
    `Field ${name}: ${markup}`,
  ]);
}

/** Only names of marks and counts, nothing the website wrote. */
function describeQuestion({ findings }: Extract<Refused, { status: "unconfirmed" }>): string {
  const confirmed = findings.map((finding) => (finding.kind === "outside-list" ? { kind: finding.kind } : { kind: finding.kind, field: finding.field }));
  return [
    `Not saved yet: the marked values came back, but this stands out in the entries. ${UNCHANGED}`,
    ...findings.map((finding) => `- ${describeFinding(finding)}`),
    "Usually another selector is needed: look at the other entries with compare_entries, and propose again.",
    `Only when you have seen that the website really is like this, propose the same selectors with "confirmed": ${JSON.stringify(confirmed)}. The person sees these counts before they approve.`,
  ].join("\n");
}

export function describeAccepted({ replay, confirmed, entries }: Accepted): string {
  const lines = ["Accepted: the marked values came back in a fresh session, and the selectors are saved in the Workflow."];
  if (entries) {
    lines.push(
      `The List selector found ${entries.found} entries on the first page; ${entries.counted} were counted while recording. If that is far apart, it takes in something else, or misses entries.`,
    );
  }
  if (confirmed.length) lines.push("As you confirmed, and the person will see:", ...confirmed.map((finding) => `- ${describeFinding(finding)}`));
  return [...lines, `Items read for the check: ${replay.items.length}. Next: watch_replay.`].join("\n");
}

function describeValuesDiffer({ replay, empty }: Extract<Refused, { status: "values-differ" }>): string {
  const lines = empty.map(
    ({ name, selector }) => `In a fresh session the selector ${JSON.stringify(selector)} of the Field ${name} found nothing where its marked value was expected.`,
  );
  return [`Refused: the marked values did not come back in a fresh session. ${UNCHANGED}`, ...lines, quoteReplay(replay)].join("\n");
}

/** Why no accepted Proposal belongs to the Workflow as it is, and what to call. `record`: what the Recording folder has. */
export function describeNotAccepted(record: ProposalRecord | undefined): string {
  if (record && record.failed >= MAX_FAILED_PROPOSALS) return NO_MORE;
  if (record?.asked && !record.asked.hasFailedSince) {
    return "propose_selectors asked you about selectors you proposed, and you have not confirmed that. Call it again: with other selectors, or with the same ones and what you confirm.";
  }
  if (record?.failed) return LAST_FAILED;
  if (record?.accepted) return "The Workflow has changed since your proposal was accepted. Call propose_selectors again.";
  return "This Workflow has the automatic selectors: you have not proposed any yet. Call compare_entries, then propose_selectors.";
}

/** `isLast`: this was the last failed proposal that is taken. */
export function describeRefusal(outcome: Refused, isLast: boolean): string {
  return isLast ? `${refusalOf(outcome)}\n${STOP}` : refusalOf(outcome);
}

function refusalOf(outcome: Refused): string {
  switch (outcome.status) {
    case "unconfirmed":
      return describeQuestion(outcome);
    case "not-the-marks":
      return `Refused: give exactly one selector for each mark, and no other.\n${outcome.problems.join("\n")}\n${UNCHANGED}`;
    case "not-standard":
      return `Refused: these are not standard CSS, nor xpath/ followed by an XPath expression: ${outcome.selectors.map((s) => JSON.stringify(s)).join(", ")}. ${UNCHANGED}`;
    case "approved":
      return "Refused: the person has approved this Workflow, so its selectors stay as they are.";
    case "changed":
      return "Refused: the Workflow changed while the selectors were being checked. Compare the entries and propose again.";
    case "no-entries":
      return `Refused: in a fresh session the List selector ${JSON.stringify(outcome.selector)} found no visible entry. Names that differ from one visit to the next cannot be used. ${UNCHANGED}`;
    case "values-differ":
      return describeValuesDiffer(outcome);
    case "refused-by-website":
      return `The website refused the visit, so the selectors were not checked. This says nothing against them and does not count as a failed proposal. ${UNCHANGED}\n${asWebsiteData([`problem: ${outcome.error}`])}`;
    case "no-more-proposals":
      return `Refused: ${NO_MORE}`;
    case "replay-failed":
      return `The Replay that checks the selectors did not finish. This says nothing against them and does not count as a failed proposal. ${TRY_AGAIN} ${UNCHANGED}\n${asWebsiteData([`problem: ${outcome.error}`])}`;
    default:
      return assertNever(outcome);
  }
}
