// Fails if the Dockerfile's Playwright base image tag differs from the exact playwright version in package.json.
import { readFileSync } from "node:fs";

const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const want = pkg.dependencies?.playwright ?? pkg.devDependencies?.playwright;
const tag = readFileSync("Dockerfile", "utf8").match(/mcr\.microsoft\.com\/playwright:v([\d.]+)-/)?.[1];

if (!want || !/^\d+\.\d+\.\d+$/.test(want)) {
  console.error(`playwright must be pinned to an exact version in package.json (found: ${want})`);
  process.exit(1);
}
if (tag !== want) {
  console.error(`Dockerfile Playwright image v${tag} does not match package.json playwright ${want}`);
  process.exit(1);
}
console.log(`Playwright image matches package.json (${want}).`);
