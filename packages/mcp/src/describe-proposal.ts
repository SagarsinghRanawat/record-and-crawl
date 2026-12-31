/** What came of comparing entries and of checking a Proposal, in words the agent can act on. */
import { assertNever } from "@webcrawler/dsl";
import { describeReplay, MAX_MARKUP, type EntriesComparison, type MarkedMarkup, type ProposalOutcome, type Recording } from "@webcrawler/recordings";
import { asWebsiteData } from "./website-data.js";

type Accepted = Extract<ProposalOutcome, { status: "accepted" }>;
type Refused = Exclude<ProposalOutcome, Accepted>;
type Around = MarkedMarkup["fields"][number]["elements"][number]["around"];

const UNCHANGED = "The Workflow stays as it was.";

export function describeComparison(recording: Recording, comparison: EntriesComparison): string {
  if (comparison.status === "not-found") {
    const quoted = asWebsiteData(markedLines(recording));
    return `Page: ${comparison.url}\nThe marked values are not on the page in this fresh session: the website may have changed since the Recording. They were:\n${quoted}`;
  }
  const { list, fields } = comparison.markup;
  const lines = [...(list ? listLines(list) : []), ...fields.flatMap(fieldLines)];
  return [
    `Page: ${comparison.url}`,
    `What each marked Field reads: ${readsOf(recording)}`,
    `Scripts and styles are left out. Long texts and attributes are shortened, and each element is cut after ${MAX_MARKUP} characters; a note stands where that happened.`,
    ...(list ? ["The entries are all elements of the marked entries' kind beside them, so a heading can be among them."] : []),
    asWebsiteData([...markedLines(recording), ...lines]),
  ].join("\n");
}

/** What a Field reads stays as it was marked: a Proposal only says where. */
function readsOf({ annotations }: Recording): string {
  const reads = annotations.fields.map(({ field, attribute, inItem }) => {
    const what = attribute ? `attribute ${JSON.stringify(attribute)}` : "text";
    return `${field} (${what}, ${inItem ? "in the entry" : "in the page"})`;
  });
  return `${reads.join(", ")}.`;
}

const markedLines = ({ golden }: Recording): string[] => golden.map((values, i) => `marked values ${i + 1}: ${JSON.stringify(values)}`);

const aroundLines = (around: Around): string[] => around.map(({ tag, place, of }) => `  ${tag} (child ${place} of ${of})`);

function listLines({ around, count, marked, others }: NonNullable<MarkedMarkup["list"]>): string[] {
  return [
    "around the entries, from the outside in:",
    ...aroundLines(around),
    ...marked.map(({ place, markup }) => `marked entry, ${place} of ${count}: ${markup}`),
    ...others.map(({ place, markup }) => `other entry, ${place} of ${count}: ${markup}`),
  ];
}

function fieldLines({ name, elements }: MarkedMarkup["fields"][number]): string[] {
  if (!elements.length) return [`Field ${name}: its marked value is not on the page now`];
  return elements.flatMap(({ around, markup }) => [`Field ${name}, around it from the outside in:`, ...aroundLines(around), `Field ${name}: ${markup}`]);
}

export function describeAccepted({ replay, entries }: Accepted): string {
  const lines = ["Accepted: the marked values came back in a fresh session, and the selectors are saved in the Workflow."];
  if (entries) {
    lines.push(
      `The List selector found ${entries.found} entries on the first page; ${entries.counted} were counted while recording. If that is far apart, it takes in something else, or misses entries.`,
    );
  }
  return [...lines, `Items read for the check: ${replay.items.length}. Next: watch_replay.`].join("\n");
}

export function describeRefusal(outcome: Refused): string {
  switch (outcome.status) {
    case "not-the-marks":
      return `Refused: give exactly one selector for each mark, and no other.\n${outcome.problems.join("\n")}\n${UNCHANGED}`;
    case "not-standard":
      return `Refused: these are not standard CSS, nor xpath/ followed by an XPath expression: ${outcome.selectors.map((s) => JSON.stringify(s)).join(", ")}. ${UNCHANGED}`;
    case "approved":
      return "Refused: the person has approved this Workflow, so its selectors stay as they are.";
    case "changed":
      return "Refused: the Workflow changed while the selectors were being checked. Compare the entries and propose again.";
    case "no-entries":
      return `Refused: in a fresh session the List selector found no visible entry. Names that differ from one visit to the next cannot be used. ${UNCHANGED}`;
    case "values-differ":
      return `Refused: the marked values did not come back in a fresh session. ${UNCHANGED}\n${asWebsiteData(describeReplay(outcome.replay))}`;
    case "replay-failed":
      return `Refused: the Replay that checks the selectors did not finish. ${UNCHANGED}\n${asWebsiteData([`problem: ${outcome.error}`])}`;
    default:
      return assertNever(outcome);
  }
}
