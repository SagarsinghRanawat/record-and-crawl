/**
 * The program a chat app starts (the command is in .mcp.json). It talks over stdin and stdout, so nothing
 * else may be written to stdout.
 *   --recordings DIR  default: the checkout's recordings/
 *   --in-home         keep them in webcrawler/recordings in the person's home folder instead: what the installed plugin
 *                     uses, so an update or uninstall never touches them
 */
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { openInDefaultBrowser } from "@webcrawler/executor";
import { createChatTools } from "./chat-server.js";
import { personAt } from "./person.js";

const { values } = parseArgs({ options: { recordings: { type: "string" }, "in-home": { type: "boolean", default: false } } });
const defaultDir = values["in-home"] ? join(homedir(), "webcrawler", "recordings") : fileURLToPath(new URL("../../../recordings", import.meta.url));
console.log = console.error; // a stray message on stdout would break the connection
console.info = console.error;

const tools = createChatTools({
  recordingsDir: values.recordings ?? defaultDir,
  person: personAt(openInDefaultBrowser),
});
const connection = serveStdio(() => tools.server(), { onerror: (e) => console.error("Connection problem:", e) });

const shutdown = () => {
  void Promise.allSettled([tools.close(), connection.close()]).finally(() => process.exit(0));
};
// The chat app closes stdin when it is done: no window may stay behind.
process.stdin.once("close", shutdown);
process.stdin.once("end", shutdown);
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
process.on("unhandledRejection", (e) => console.error("Unexpected error (the server keeps running):", e));
