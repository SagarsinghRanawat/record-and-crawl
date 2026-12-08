/** `webcrawler tutorial`: starts the local fixture site and runs the guided recorder tutorial on it. */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { startFixtureSite } from "@webcrawler/fixture-site";
import type { Io } from "./commands.js";
import { startTutorial } from "@webcrawler/tutorial";
import { checkRecording } from "./check.js";

export async function tutorial(args: string[], io: Io): Promise<number> {
  const { values } = parseArgs({ args, options: { channel: { type: "string" }, out: { type: "string" } } });
  const outDir = values.out ? resolve(values.out) : mkdtempSync(join(tmpdir(), "webcrawler-tutorial-"));
  const site = await startFixtureSite();
  try {
    const opts: Parameters<typeof startTutorial>[0] = { siteUrl: site.url, outDir, check: checkRecording };
    if (values.channel) opts.channel = values.channel;
    const t = await startTutorial(opts);
    io.out("Recorder tutorial: 3 short lessons on a practice site that runs on this computer.");
    io.out("Follow the yellow panel in the browser: it points at what to click next. Close the browser to stop at any time.");
    const summary = await t.done;
    io.out(`\nCompleted ${summary.completed.length} of ${summary.total} lessons${summary.completed.length ? `: ${summary.completed.join(", ")}` : ""}.`);
    io.out(`Practice recordings are in ${summary.dir}`);
    return summary.completed.length === summary.total ? 0 : 1;
  } finally {
    await site.close();
  }
}
