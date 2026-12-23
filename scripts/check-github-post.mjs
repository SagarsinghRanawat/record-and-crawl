// A Claude Code PreToolUse hook (.claude/settings.json). This repo is public, so an agent's `gh` post is stopped when it
// holds personal details. It is a safety net: it knows only the patterns below, and only posts made with `gh`.
import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";

const VALUE = String.raw`("[^"]*"|'[^']*'|[^\s"';&|)]+)`;
const GH_POST = /\bgh(?:\.exe)?\s[^\n;|&]*?\b(?:issue|pr|release|gist|repo|label|discussion)\s+(?:create|comment|edit|close|reopen|review|merge)\b/;
const GH_API = /\bgh(?:\.exe)?\s+api\b/;
const GH_API_WRITE = /(?:-X|--method)[=\s]*["']?(?:POST|PUT|PATCH)|\s(?:-f|-F|--field|--raw-field|--input)[=\s]/;
const FILE_FLAG = new RegExp(String.raw`(?:--body-file|--notes-file|--input|--field|-F)(?:=|\s+)(?:([\w[\]]+=@)?${VALUE})`, "g");
const FILE_READ = new RegExp(String.raw`(?:\bcat|\bGet-Content(?:\s+-Raw)?|\$\(<)\s+${VALUE}`, "g");
const PLACE = new RegExp(String.raw`(?:\bcd|\bSet-Location|\bgit\s+-C|>)\s*${VALUE}`, "g");
const TEXT_FLAG = /(?:(?:--body|--title|--notes|--comment|-b|-t|-c)(?:=|\s+)|\b(?:body|title)=)"?\$(?:\{?(\w+)\}?|\((?!\s*(?:cat\b|<)))/g;

const ALLOWED_EMAIL = /^(?:git@github\.com|no-?reply@.+|.+@users\.noreply\.github\.com|.+@(?:.+\.)?example\.(?:com|org|net))$/i;
const PERSONAL = [
  { kind: "an email address", pattern: /[\w.+-]+@[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}\b/gi, allowed: ALLOWED_EMAIL },
  { kind: "a home folder path", pattern: /(?:\b[a-z]:[\\/]+|\/[a-z]\/|(?<![\w.])\/)Users[\\/]+[\w.-]+/gi },
  { kind: "a home folder path", pattern: /\b[A-Z]--Users-\w+/g },
  { kind: "an access token", pattern: /\b(?:gh[pousr]_\w{20,}|github_pat_\w{20,}|sk-[\w-]{20,}|AKIA[A-Z0-9]{16}|eyJ[\w-]{20,}\.[\w-]+)/g },
  { kind: "a private key", pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g },
];

function isGitHubPost(command) {
  return GH_POST.test(command) || (GH_API.test(command) && GH_API_WRITE.test(command));
}

function toLocalPath(raw, cwd, command) {
  const plain = raw.replace(/^["']|["']$/g, "").replace(/\$\{?(\w+)\}?/g, (whole, name) => variableValue(name, command) ?? whole);
  const path = plain
    .replace(/^~(?=[\\/])/, homedir())
    .replace(/^\/tmp(?=\/)/, tmpdir())
    .replace(/^\/([a-z])\//i, process.platform === "win32" ? "$1:/" : "/$1/");
  return isAbsolute(path) ? path : join(cwd, path);
}

function variableValue(name, command) {
  const assigned = command.match(new RegExp(String.raw`(?:^|[\s;&])\$?${name}\s*=\s*${VALUE}`));
  return assigned ? assigned[1].replace(/^["']|["']$/g, "") : process.env[name];
}

const isFile = (path) => existsSync(path) && statSync(path).isFile();

/** The text the command would post: the command itself, and every file it reads the text from. */
function collectPost(command, cwd) {
  const texts = [];
  const unreadable = [];
  const hasHeredoc = /<<|@['"]\r?\n/.test(command);
  const readPath = (raw, isRequired) => {
    const path = toLocalPath(raw, cwd, command);
    if (isFile(path)) texts.push(readFileSync(path, "utf8"));
    else if (isRequired && !hasHeredoc) unreadable.push(raw);
  };

  const readsFile = FILE_READ.test(command);
  FILE_READ.lastIndex = 0;
  let rest = command.replace(FILE_FLAG, (whole, field, value) => {
    if (!field && /^["']?[\w[\]]+=(?!@)/.test(value)) return whole; // a plain field: `-F issue_id=5`
    const file = value.replace(/^(["']?)(?:[\w[\]]+=)?@/, "$1");
    if (file !== "-" || !readsFile) readPath(file, true);
    return "";
  });
  rest = rest.replace(FILE_READ, (_whole, value) => { readPath(value, true); return ""; });
  rest = rest.replace(PLACE, "");

  for (const [whole, name] of command.matchAll(TEXT_FLAG)) {
    const isKnown = name !== undefined && new RegExp(String.raw`\$?\b${name}\s*=(?!\s*\$\((?!\s*(?:cat\b|<)))`).test(command);
    if (!isKnown && !hasHeredoc) unreadable.push(whole);
  }
  // `DIR=C:/...` only names a place on this computer; as a posted text it would be in a body flag.
  rest = rest.replace(new RegExp(String.raw`(^|[\s;&])\$?(\w+)\s*=\s*${VALUE}`, "g"), (whole, start, _name, value) =>
    existsSync(toLocalPath(value, cwd, command)) ? start : whole);
  texts.push(rest);
  return { texts, unreadable };
}

function personalDetailsIn(text) {
  return PERSONAL.filter(({ pattern, allowed }) => (text.match(pattern) ?? []).some((found) => !allowed?.test(found))).map(({ kind }) => kind);
}

function reasonToStop({ command, cwd }) {
  if (!isGitHubPost(command)) return undefined;
  const { texts, unreadable } = collectPost(command, cwd);
  const kinds = [...new Set(texts.flatMap(personalDetailsIn))];
  if (kinds.length > 0) {
    return `This GitHub post holds ${kinds.join(" and ")}, and this repo is public. Take it out of the text, then post again.`;
  }
  if (unreadable.length > 0) {
    return "This GitHub post's text cannot be checked for personal details before it is sent. "
      + "Write the text to a file in one call, then post it in the next with --body-file and the file's literal path.";
  }
  return undefined;
}

function deny(reason) {
  const hookSpecificOutput = { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason };
  process.stdout.write(JSON.stringify({ hookSpecificOutput }));
}

try {
  const input = JSON.parse(readFileSync(0, "utf8"));
  const reason = reasonToStop({ command: input.tool_input?.command ?? "", cwd: input.cwd ?? process.cwd() });
  if (reason) deny(reason);
} catch (error) {
  deny(`The check for personal details failed, so the command was stopped: ${error instanceof Error ? error.message : String(error)}`);
}
