/** What stands out in the entries of a Replay, in the words that both the agent and the person get. */
import { assertNever } from "@webcrawler/dsl";
import type { EntryFinding } from "@webcrawler/executor";

export function describeFinding(finding: EntryFinding): string {
  const counted = `${finding.count} of ${finding.of} entries`;
  switch (finding.kind) {
    case "empty-field":
      return `The Field ${finding.field} is empty in ${counted}.`;
    case "other-part":
      return `The Field ${finding.field} is read from another part of the entry than in the marked ones, in ${counted}.`;
    case "outside-list":
      return `${counted} lie outside the part of the page that holds the marked ones.`;
    default:
      return assertNever(finding);
  }
}
