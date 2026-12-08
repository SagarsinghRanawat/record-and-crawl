/**
 * `npm start`: starts the local demo web server and opens its home page in the default browser.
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

const opts: Parameters<typeof startWebServer>[0] = {};
if (values.port) opts.port = Number(values.port);
if (values.recordings) opts.recordingsDir = values.recordings;
if (values.channel) opts.channel = values.channel;

const server = await startWebServer(opts);
console.log(`Webcrawler is running: ${server.url}`);
console.log(`Practice site: ${server.practiceUrl}`);
console.log("Press Ctrl+C to stop.");

if (!values["no-open"]) {
  const [cmd, args] =
    process.platform === "win32"
      ? ["cmd", ["/c", "start", "", server.url]]
      : process.platform === "darwin"
        ? ["open", [server.url]]
        : ["xdg-open", [server.url]];
  spawn(cmd, args as string[], { detached: true, stdio: "ignore" })
    .on("error", () => undefined)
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
