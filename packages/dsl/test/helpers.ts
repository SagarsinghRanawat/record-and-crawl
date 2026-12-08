import { readFileSync } from "node:fs";
import { parseWorkflow, type Workflow } from "../src/index.js";

const read = (name: string): unknown => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));

/** The raw fixture, exactly as written (defaults not applied). */
export const rawSampleWorkflow = (): Workflow => read("filings.flow.json") as Workflow;

/** The sample Workflow in canonical form (parsed, defaults applied). Fresh copy each call so tests can mutate freely. */
export const sampleWorkflow = (): Workflow => {
  const r = parseWorkflow(read("filings.flow.json"));
  if (!r.ok) throw new Error(`sample workflow fixture is invalid: ${JSON.stringify(r.issues)}`);
  return r.workflow;
};

export const devtoolsRecording = (): unknown => read("devtools-recording.json");
