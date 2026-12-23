/** Starts the bundled server (main.js), and says in plain words what is missing when it cannot. Written by hand; needs no packages. */
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const MIN_NODE = 22;

if (Number(process.versions.node.split(".")[0]) < MIN_NODE) {
  console.error(`Webcrawler needs Node ${MIN_NODE} or newer; this is ${process.version}. Get it from https://nodejs.org`);
  process.exit(1);
}
try {
  await import("./main.js");
} catch (e) {
  if (e?.code !== "ERR_MODULE_NOT_FOUND") throw e;
  console.error(`Webcrawler's packages are not installed. Run: npm ci --omit=dev --ignore-scripts --prefix "${root}"\n${e.message}`);
  process.exit(1);
}
