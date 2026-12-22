// scripts/check-github-post.mjs: the hook that stops an agent's GitHub post when it holds personal details.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

const SCRIPT = fileURLToPath(new URL("../../../scripts/check-github-post.mjs", import.meta.url));
// Put together here, so this file holds nothing that looks like a real address or token.
const EMAIL = ["someone", "mail.test"].join("@");
const TOKEN = `ghp_${"a1".repeat(18)}`;
const HOME = ["C:", "Users", "someone", "notes.txt"].join("\\");

let dir = "";
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "post-check-"));
  writeFileSync(join(dir, "clean.md"), "## Report\nAll 40 tests pass. Co-Authored-By: Bot <noreply@anthropic.com>");
  writeFileSync(join(dir, "personal.md"), `## Report\nRan it from ${HOME}`);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function reasonFor(command: string): string | undefined {
  const input = JSON.stringify({ cwd: dir, tool_input: { command } });
  const { stdout } = spawnSync(process.execPath, [SCRIPT], { input, encoding: "utf8" });
  return stdout ? JSON.parse(stdout).hookSpecificOutput.permissionDecisionReason : undefined;
}

describe("stops a GitHub post that holds personal details", () => {
  test.each([
    ["an email in the text", `gh issue comment 5 --body "mail ${EMAIL}"`, "an email address"],
    ["a token in the text", `gh pr edit 5 --title "${TOKEN}"`, "an access token"],
    ["a home path in the text", `gh pr comment 5 --body 'see ${HOME}'`, "a home folder path"],
    ["a home path in a heredoc", `gh issue create --title x --body "$(cat <<'EOF'\nIt's in /c/Users/someone/x\nEOF\n)"`, "a home folder path"],
    ["a body file", "gh issue comment 5 --body-file personal.md", "a home folder path"],
    ["the short body file flag", 'gh pr create -t x -F "personal.md"', "a home folder path"],
    ["a file read into the text", 'gh issue close 5 --comment "$(cat personal.md)"', "a home folder path"],
    ["a file piped in", "cat personal.md | gh issue comment 5 --body-file -", "a home folder path"],
    ["an API field file", "gh api repos/o/r/issues/5/comments -F body=@personal.md", "a home folder path"],
    ["a quoted API field file", 'gh api repos/o/r/issues/5/comments -F "body=@personal.md"', "a home folder path"],
    ["a file named by a variable", 'F=personal.md; gh issue comment 5 --body-file "$F"', "a home folder path"],
    ["the repo flag before the command", `gh -R o/r issue comment 5 --body "${EMAIL}"`, "an email address"],
  ])("%s", (_name, command, kind) => {
    expect(reasonFor(command)).toContain(kind);
  });

  test("never repeats the personal detail in its reason", () => {
    expect(reasonFor(`gh issue comment 5 --body "${EMAIL}"`)).not.toContain(EMAIL);
  });
});

describe("stops a GitHub post it cannot check", () => {
  test.each([
    ["a missing body file", "gh issue comment 5 --body-file missing.md"],
    ["text from another command", 'gh issue comment 5 --body "$(node make-report.js)"'],
    ["a closing comment from another command", 'gh issue close 5 --comment "$(node make-report.js)"'],
    ["an API field from another command", 'gh api repos/o/r/issues/5/comments -f body="$(node make-report.js)"'],
    ["an unknown variable", 'gh issue comment 5 --body "$NO_SUCH_TEXT"'],
  ])("%s", (_name, command) => {
    expect(reasonFor(command)).toContain("cannot be checked");
  });
});

describe("lets everything else through", () => {
  test.each([
    ["a clean text", 'gh issue comment 5 --body "All tests pass"'],
    ["a clean body file", "gh issue comment 5 --body-file clean.md"],
    ["a clean heredoc", "gh issue comment 5 --body-file - <<'EOF'\nIt's done: node@26.6.11\nEOF"],
    ["a plain API field", "gh api --method POST repos/o/r/issues/5/sub_issues -F sub_issue_id=9"],
    ["reading an issue", "gh issue view 5 --json comments"],
    ["a command that is not a post", `git log --author=${EMAIL}`],
  ])("%s", (_name, command) => {
    expect(reasonFor(command)).toBeUndefined();
  });

  test("a clean body file named by its full path, after changing folder", () => {
    expect(reasonFor(`cd "${dir}" && gh issue comment 5 --body-file "${join(dir, "clean.md")}"`)).toBeUndefined();
  });
});
