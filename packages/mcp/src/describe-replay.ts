/** What a Replay did, as the agent gets it: the program's own words first, then what the website may have written, quoted. */
import { replayLines, type ReplaySummary } from "@webcrawler/recordings";
import { asWebsiteData } from "./website-data.js";

export function quoteReplay(replay: ReplaySummary): string {
  const lines = replayLines(replay);
  const textOf = (fromWebsite: boolean) => lines.filter((line) => line.isFromWebsite === fromWebsite).map((line) => line.text);
  const quoted = textOf(true);
  return [
    ...(replay.endReason ? [] : ["✗ The Replay did not finish."]),
    ...textOf(false),
    ...(quoted.length ? [asWebsiteData(quoted)] : []),
  ].join("\n");
}
