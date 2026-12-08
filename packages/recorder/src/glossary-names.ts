/** The old names, kept as aliases of the glossary names until the contract step deletes them. */
import { goldenItems, type RecordingOptions, type RecordingResult } from "./session.js";

/** @deprecated Use RecordingOptions. */
export type RecordOptions = RecordingOptions;
/** @deprecated Use RecordingResult. */
export type RecordResult = RecordingResult;
/** @deprecated Use goldenItems. */
export const goldenRecords = goldenItems;
