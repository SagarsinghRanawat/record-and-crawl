/**
 * The program a chat app starts (the command is in .mcp.json). It talks over stdin and stdout, so nothing
 * else may be written to stdout.
 *   --recordings DIR  default: the checkout's recordings/
 */
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { openInDefaultBrowser } from "@webcrawler/executor";
import { createChatTools } from "./chat-server.js";
import { personAt } from "./person.js";

const { values } = parseArgs({ options: { recordings: { type: "string" } } });
console.log = console.error; // a stray message on stdout would break the connection
console.info = console.error;

const tools = createChatTools({
  recordingsDir: values.recordings ?? fileURLToPath(new URL("../../../recordings", import.meta.url)),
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
