/** The old names, kept as aliases of the glossary's names until the contract step removes them. */
import { itemKey } from "./golden.js";
import { replayWorkflow, type ItemValues } from "./replay.js";

export type RecordValues = ItemValues;
export const recordKey = itemKey;
export const replayFlow = replayWorkflow;
