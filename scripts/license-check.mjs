// Fails if any installed package (direct or transitive) uses a copyleft license we excluded (design.md §12).
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const DENY = /\b(AGPL|SSPL|GPL)\b/i; // GPL family; LGPL is allowed below
const ALLOW_EXCEPTION = /\bLGPL\b/i;

function licenseOf(pkg) {
  if (typeof pkg.license === "string") return pkg.license;
  if (pkg.license && typeof pkg.license.type === "string") return pkg.license.type;
  if (Array.isArray(pkg.licenses)) return pkg.licenses.map((l) => l.type ?? l).join(" OR ");
  return "UNKNOWN";
}

const seen = new Map();
function walk(dir) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const full = join(dir, entry.name);
    if (entry.name.startsWith("@")) { walk(full); continue; }
    const manifest = join(full, "package.json");
    if (existsSync(manifest)) {
      const pkg = JSON.parse(readFileSync(manifest, "utf8"));
      if (pkg.name && !seen.has(`${pkg.name}@${pkg.version}`)) {
        seen.set(`${pkg.name}@${pkg.version}`, licenseOf(pkg));
      }
    }
    walk(join(full, "node_modules"));
  }
}
walk("node_modules");

const denied = [...seen].filter(([, lic]) => DENY.test(lic) && !ALLOW_EXCEPTION.test(lic) && !/\bOR\b.*\b(MIT|Apache|BSD|ISC)\b|\b(MIT|Apache|BSD|ISC)\b.*\bOR\b/i.test(lic));
const unknown = [...seen].filter(([, lic]) => lic === "UNKNOWN");

console.log(`Checked ${seen.size} packages.`);
if (unknown.length) console.warn(`No license field (review manually):\n  ${unknown.map(([n]) => n).join("\n  ")}`);
if (denied.length) {
  console.error(`Disallowed licenses:\n  ${denied.map(([n, l]) => `${n}: ${l}`).join("\n  ")}`);
  process.exit(1);
}
console.log("License check passed.");
