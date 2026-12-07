/** Writes the sample filings flow in both formats so they can be inspected (and the Recorder one imported into Chrome DevTools). */
import { writeFileSync } from "node:fs";
import { filingsFlow } from "./sample-flow.js";
import { exportToRecorder } from "./adapter.js";

const flow = filingsFlow();
const dir = new URL("../examples/", import.meta.url);
writeFileSync(new URL("filings.flow.json", dir), JSON.stringify(flow, null, 2) + "\n");
writeFileSync(new URL("filings.devtools-recorder.json", dir), JSON.stringify(exportToRecorder(flow), null, 2) + "\n");
console.log("wrote examples/filings.flow.json and examples/filings.devtools-recorder.json");
