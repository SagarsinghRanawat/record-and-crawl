/** The glossary's names, exported beside the old ones while the rename is under way (removed in the contract step). */
import { recordKey } from "./golden.js";
import { replayFlow, type RecordValues } from "./replay.js";

/** The values of one Item, by Field key. */
export type ItemValues = RecordValues;
export const itemKey = recordKey;
export const replayWorkflow = replayFlow;
