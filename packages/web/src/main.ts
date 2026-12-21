/**
 * `npm start`: starts the local web server (saved Recordings, their Items and Replays) and opens it in the default browser.
 *   --port N          default 4310
 *   --recordings DIR  default ./recordings
 *   --channel NAME    browser for Replays: chrome, msedge or chromium
 *   --no-open         do not open the home page
 */
import { parseArgs } from "node:util";
import { openInDefaultBrowser } from "@webcrawler/executor";
import { startWebServer } from "./server.js";

const { values } = parseArgs({
  options: {
    port: { type: "string" },
    recordings: { type: "string" },
    channel: { type: "string" },
    "no-open": { type: "boolean", default: false },
  },
});

const opts: Parameters<typeof startWebServer>[0] = {};
if (values.port) opts.port = Number(values.port);
if (values.recordings) opts.recordingsDir = values.recordings;
if (values.channel) opts.channel = values.channel;

const server = await startWebServer(opts);
console.log(`Webcrawler is running: ${server.url}`);
console.log("Press Ctrl+C to stop.");

if (!values["no-open"]) openInDefaultBrowser(server.url); // without a browser to open, the URL is printed above

const shutdown = () => {
  void server.close().finally(() => process.exit(0));
};
// A failure in one job must not take the whole local server down: log it and keep serving.
process.on("unhandledRejection", (e) =>
  console.error("Unexpected error (the server keeps running):", e),
);
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
