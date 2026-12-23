// Installs plugin/ the way Claude Code does (a copy outside this project, with its own npm packages) and starts it from
// another folder. The tests start it inside the checkout, where a package missing from its lockfile would go unnoticed.
import { execSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const home = mkdtempSync(join(tmpdir(), "wc try plugin-")); // with spaces, as in many people's folder names
const installed = join(home, "plugin");
cpSync("plugin", installed, { recursive: true, filter: (file) => !file.includes("node_modules") });
execSync("npm ci --omit=dev --ignore-scripts --no-audit --no-fund", { cwd: installed, stdio: "inherit" });

const client = new Client({ name: "try-plugin", version: "1" });
const env = { ...getDefaultEnvironment(), HOME: home, USERPROFILE: home };
await client.connect(new StdioClientTransport({ command: "node", args: [join(installed, "server", "start.mjs"), "--in-home"], cwd: home, env }));
try {
  for (const name of ["list_workflows", "start_tutorial", "end_tutorial"]) {
    const { content, isError } = await client.callTool({ name, arguments: {} });
    console.log(`${name}: ${content[0]?.text.split("\n")[0]}`);
    if (isError) process.exitCode = 1;
  }
} finally {
  await client.close();
  rmSync(home, { recursive: true, force: true, maxRetries: 5 });
}
