/** Writes schema/flow.schema.json from the zod schema. A test fails if the committed file drifts. */
import { writeFileSync } from "node:fs";
import { workflowJsonSchema } from "../src/index.js";

writeFileSync(new URL("../schema/flow.schema.json", import.meta.url), JSON.stringify(workflowJsonSchema(), null, 2) + "\n");
console.log("wrote schema/flow.schema.json");
