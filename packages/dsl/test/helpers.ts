import { readFileSync } from "node:fs";
import { parseFlow, type Flow } from "../src/index.js";

const read = (name: string): unknown => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));

/** The raw fixture, exactly as written (defaults not applied). */
export const rawSampleFlow = (): Flow => read("filings.flow.json") as Flow;

/** The sample flow in canonical form (parsed, defaults applied). Fresh copy each call so tests can mutate freely. */
export const sampleFlow = (): Flow => {
  const r = parseFlow(read("filings.flow.json"));
  if (!r.ok) throw new Error(`sample flow fixture is invalid: ${JSON.stringify(r.issues)}`);
  return r.flow;
};

export const devtoolsRecording = (): unknown => read("devtools-recording.json");
