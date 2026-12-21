import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const src = (p: string) => fileURLToPath(new URL(`./${p}/src/index.ts`, import.meta.url));

export default defineConfig({
  resolve: {
    // Tests run against workspace sources, never stale dist/ output.
    alias: {
      "@webcrawler/dsl": src("packages/dsl"),
      "@webcrawler/settings": src("packages/settings"),
      "@webcrawler/executor": src("packages/executor"),
      "@webcrawler/recorder": src("packages/recorder"),
      "@webcrawler/recordings": src("packages/recordings"),
      "@webcrawler/compiler": src("packages/compiler"),
      "@webcrawler/fixture-site": src("fixtures/site"),
      "@webcrawler/cli": src("packages/cli"),
      "@webcrawler/tutorial": src("packages/tutorial"),
      "@webcrawler/mcp": src("packages/mcp"),
    },
  },
  test: {
    testTimeout: 60_000,
    hookTimeout: 60_000,
    // Most test files drive a real browser; more at once makes them miss their time limits.
    maxWorkers: 3,
    include: ["packages/*/test/**/*.test.ts", "fixtures/*/test/**/*.test.ts", "spikes/*/test/**/*.test.ts"],
  },
});
