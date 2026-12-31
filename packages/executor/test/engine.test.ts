import childProcess from "node:child_process";
import { existsSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { onEnginePage } from "../src/engine.js";

const crawleeStorage = resolve("storage");

afterEach(() => {
  vi.restoreAllMocks();
  syncBuiltinESMExports();
});

// Crawlee measures memory by listing every process of the computer (PowerShell on Windows, ps elsewhere) before it opens
// a page. On a slow Windows computer that took a minute for each Replay.
it("opens its page without listing the computer's processes first, and stores nothing on disk", async () => {
  const spawn = vi.spyOn(childProcess, "spawn");
  syncBuiltinESMExports();

  expect(await onEnginePage({ headless: true }, (page) => page.evaluate(() => 1 + 1))).toBe(2);

  const programs = spawn.mock.calls.map(([program]) => program);
  expect(programs).not.toEqual([]); // the browser itself
  expect(programs.filter((program) => ["powershell", "ps"].includes(program))).toEqual([]);
  expect(existsSync(crawleeStorage)).toBe(false);
});
