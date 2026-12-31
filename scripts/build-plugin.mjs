// Builds plugin/, what a person installs in Claude Code: the MCP server bundled into one file, the files it reads, the
// skill, and the npm packages it needs with their lockfile. Claude Code installs those itself, but not workspace packages,
// so this project's own packages are bundled. The result is committed: the marketplace serves it straight from the repository.
//   node scripts/build-plugin.mjs           write it
//   node scripts/build-plugin.mjs --check   fail when the committed files are not what the sources give
import { execSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { build } from "esbuild";

const OUT = "plugin";
const PACKAGES = ["@modelcontextprotocol/server", "@puppeteer/replay", "crawlee", "fast-json-patch", "playwright", "zod"];
const SKILL = ".claude/skills/extract-data";
const read = (file) => readFileSync(file, "utf8").replace(/\r\n/g, "\n");

async function bundle() {
  const { outputFiles, metafile } = await build({
    entryPoints: ["packages/mcp/src/main.ts"],
    outfile: `${OUT}/server/main.js`,
    bundle: true,
    write: false,
    metafile: true,
    platform: "node",
    target: "node22",
    format: "esm",
    conditions: ["source"],
    external: PACKAGES.flatMap((name) => [name, `${name}/*`]),
  });
  const foreign = Object.keys(metafile.inputs).filter((file) => file.includes("node_modules"));
  if (foreign.length) throw new Error(`Add these to PACKAGES, so they are installed and not copied:\n  ${foreign.join("\n  ")}`);
  return outputFiles[0].text;
}

function manifest() {
  const versions = PACKAGES.map((name) => [name, JSON.parse(read(`node_modules/${name}/package.json`)).version]);
  const pkg = { name: "webcrawler-plugin", private: true, license: "MIT", type: "module", engines: { node: ">=22" }, dependencies: Object.fromEntries(versions) };
  return `${JSON.stringify(pkg, null, 2)}\n`;
}

const files = new Map([
  [`${OUT}/server/main.js`, await bundle()],
  [`${OUT}/package.json`, manifest()],
  [`${OUT}/LICENSE`, read("LICENSE")],
  // Read at run time, next to the bundle's folder as next to each package's src/.
  [`${OUT}/injected/outline.js`, read("packages/mcp/injected/outline.js")],
  [`${OUT}/injected/entries.js`, read("packages/recordings/injected/entries.js")],
  [`${OUT}/injected/recorder.js`, read("packages/recorder/injected/recorder.js")],
  [`${OUT}/public/index.html`, read("packages/web/public/index.html")],
  // An installed skill is called by its plugin's name.
  ...readdirSync(SKILL).map((file) => [`${OUT}/skills/extract-data/${file}`, read(join(SKILL, file)).replaceAll("/extract-data", "/webcrawler:extract-data")]),
]);
const stale = [...files].filter(([file, text]) => !existsSync(file) || read(file) !== text).map(([file]) => file);
const lockfile = `${OUT}/package-lock.json`;

if (process.argv.includes("--check")) {
  const locked = existsSync(lockfile) ? JSON.parse(read(lockfile)).packages[""].dependencies : {};
  if (JSON.stringify(locked) !== JSON.stringify(JSON.parse(manifest()).dependencies)) stale.push(lockfile);
  if (stale.length) {
    console.error(`The plugin is out of date. Run: npm run build-plugin\n  ${stale.join("\n  ")}`);
    process.exit(1);
  }
  console.log("The plugin is up to date.");
} else {
  for (const file of stale) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, files.get(file));
  }
  execSync("npm install --package-lock-only --ignore-scripts --no-audit --no-fund", { cwd: OUT, stdio: "inherit" });
  console.log(stale.length ? `Wrote:\n  ${stale.join("\n  ")}` : "Nothing to change.");
}
