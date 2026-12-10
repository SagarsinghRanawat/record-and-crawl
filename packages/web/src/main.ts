/**
 * `npm start`: starts the local web server and opens its home page in the default browser.
 *   --port N          default 4310
 *   --recordings DIR  default ./recordings
 *   --channel NAME    browser for recording: chrome, msedge or chromium
 *   --no-open         do not open the home page
 */
import { spawn } from "node:child_process";
import { parseArgs } from "node:util";
import { startWebServer } from "./server.js";

const { values } = parseArgs({
  options: {
    port: { type: "string" },
    recordings: { type: "string" },
    channel: { type: "string" },
    "no-open": { type: "boolean", default: false },
  },
});

/** The command that opens a page in the computer's default browser. */
function openCommand(url: string): [string, string[]] {
  if (process.platform === "win32") return ["cmd", ["/c", "start", "", url]];
  if (process.platform === "darwin") return ["open", [url]];
  return ["xdg-open", [url]];
}

const opts: Parameters<typeof startWebServer>[0] = {};
if (values.port) opts.port = Number(values.port);
if (values.recordings) opts.recordingsDir = values.recordings;
if (values.channel) opts.channel = values.channel;

const server = await startWebServer(opts);
console.log(`Webcrawler is running: ${server.url}`);
console.log(`Practice site: ${server.practiceUrl}`);
console.log("Press Ctrl+C to stop.");

if (!values["no-open"]) {
  const [cmd, args] = openCommand(server.url);
  spawn(cmd, args, { detached: true, stdio: "ignore" })
    .on("error", () => undefined) // no browser to open: the URL is printed above
    .unref();
}

const shutdown = () => {
  void server.close().finally(() => process.exit(0));
};
// A failure in one job must not take the whole local server down: log it and keep serving.
process.on("unhandledRejection", (e) =>
  console.error("Unexpected error (the server keeps running):", e),
);
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
