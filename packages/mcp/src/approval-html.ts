/** What the approval page shows. Plain HTML without scripts; every value is escaped. */
import { assertNever } from "@webcrawler/dsl";
import { websiteOf } from "@webcrawler/recorder";
import type { EntryFinding } from "@webcrawler/executor";
import type { Recording, ReplaySummary } from "@webcrawler/recordings";
import { describeFinding } from "./describe-finding.js";

export type ApprovalQuestion =
  /** "Does the Watch replay look right?", with the Items it collected, what stands out in them and where the Next-page control led. */
  | { kind: "workflow"; recording: Recording; replay: ReplaySummary; findings: EntryFinding[] }
  /** "May the agent go to another website, or mark a Next-page control that leads to one?" */
  | { kind: "other-website"; from: string; to: string }
  /** "The agent has used up its tries on this website. May it go on?" */
  | { kind: "more-tries"; website: string }
  /** "The agent has not got closer to what you asked for in a while. Let it go on, tell it something, or stop it?" */
  | { kind: "check-in"; asked: string; page: string; recent: string[] };

/** The longest note the person can send the agent from a check-in. */
export const MAX_NOTE_LENGTH = 500;

const MAX_ITEMS_SHOWN = 100;
const MAX_VALUE_LENGTH = 300;

const escapeHtml = (text: string): string =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

function showValue(value: unknown): string {
  const text = typeof value === "string" ? value : JSON.stringify(value ?? "");
  return escapeHtml(text.length > MAX_VALUE_LENGTH ? `${text.slice(0, MAX_VALUE_LENGTH)}…` : text);
}

function itemsTable(items: ReplaySummary["items"]): string {
  if (!items.length) return "<p>No Items were collected.</p>";
  const shown = items.slice(0, MAX_ITEMS_SHOWN);
  const keys = [...new Set(shown.flatMap((item) => Object.keys(item)))];
  const head = keys.map((key) => `<th>${escapeHtml(key)}</th>`).join("");
  const rows = shown.map((item) => `<tr>${keys.map((key) => `<td>${showValue(item[key])}</td>`).join("")}</tr>`).join("\n");
  const more = items.length > shown.length ? `<p>… and ${items.length - shown.length} more.</p>` : "";
  return `<div class="scroll"><table><tr>${head}</tr>\n${rows}</table></div>${more}`;
}

/** Where the Next-page control says it leads, and where the Replay really went: a page's script can send it elsewhere. */
function nextPageSection(recording: Recording, replay: ReplaySummary): string {
  const next = recording.annotations.nextPage;
  if (!next) return "<p>No Next-page control is marked, so only one page is read.</p>";
  const name = next.text ? `“${escapeHtml(next.text)}”` : "The marked control";
  const says = next.leadsTo
    ? `${name} leads to <code>${escapeHtml(next.leadsTo)}</code>.`
    : `${name} does not say where it leads: only the page's own script knows.`;
  const visited = replay.pageUrls.map((url, i) => `<li>Page ${i + 1}: <code>${escapeHtml(url)}</code></li>`).join("");
  const home = websiteOf(recording.annotations.list?.pageUrl ?? recording.finalUrl);
  const addresses = next.leadsTo ? [next.leadsTo, ...replay.pageUrls] : replay.pageUrls;
  const others = new Set(addresses.map(websiteOf).filter((website) => website !== home));
  const warning = others.size
    ? `<p class="warning">It leaves the website you recorded (${escapeHtml(home)}) for: ${escapeHtml([...others].join(", "))}.</p>`
    : "";
  return `${warning}<p>${says}</p><p>In the Watch replay it went to:</p><ul>${visited}</ul>`;
}

/** What the agent says is how the website is: only the person can tell whether that is right. */
function findingsSection(findings: readonly EntryFinding[]): string {
  if (!findings.length) return "";
  const lines = findings.map((finding) => `<li>${escapeHtml(describeFinding(finding))}</li>`).join("");
  return `<h2>Check this before you approve</h2>
<div class="warning"><p>This stood out in the entries. Look at the Items below, or at the website, to see whether it is right.</p><ul>${lines}</ul></div>`;
}

function workflowQuestion({ recording, replay, findings }: Extract<ApprovalQuestion, { kind: "workflow" }>): string {
  const problem = replay.error ? `<p class="warning">${escapeHtml(replay.error)}</p>` : "";
  return `<h1>Does this Workflow do what you want?</h1>
<p>It starts at <code>${escapeHtml(recording.startUrl)}</code>.</p>${problem}
${findingsSection(findings)}
<h2>Next page</h2>${nextPageSection(recording, replay)}
<h2>Items collected: ${replay.items.length}</h2>${itemsTable(replay.items)}`;
}

function describe(question: ApprovalQuestion): string {
  switch (question.kind) {
    case "workflow":
      return workflowQuestion(question);
    case "other-website":
      return `<h1>Allow another website?</h1>
<p>The agent is about to leave <strong>${escapeHtml(question.from)}</strong>
for <strong>${escapeHtml(question.to)}</strong>.</p><p>If you did not expect this, do not approve it.</p>`;
    case "more-tries":
      return `<h1>Let the agent go on?</h1>
<p>It has used up its tries on <strong>${escapeHtml(question.website)}</strong> without a finished Workflow.</p>
<p>Going on uses more of your chat app's tokens. You can also show the steps yourself instead.</p>`;
    case "check-in":
      return checkIn(question);
    default:
      return assertNever(question);
  }
}

function checkIn({ asked, page, recent }: Extract<ApprovalQuestion, { kind: "check-in" }>): string {
  const steps = recent.map((step) => `<li>${escapeHtml(step)}</li>`).join("");
  return `<h1>Is the agent still on track?</h1>
<p>You asked for: <strong>${escapeHtml(asked)}</strong></p>
<p>It has done several page actions without getting closer, and is now on <code>${escapeHtml(page)}</code>.</p>
<h2>What it did last</h2><ol>${steps}</ol>`;
}

/** The answer buttons, and for a check-in a box for a note to the agent. */
function answerForm(question: ApprovalQuestion, path: string): string {
  if (question.kind !== "check-in") {
    return `<form method="post" action="${path}">
  <button name="decision" value="approve">Approve</button>
  <button name="decision" value="refuse">Do not approve</button>
</form>`;
  }
  return `<form method="post" action="${path}" class="note">
  <label for="note">Tell the agent (optional): where to look, or what you meant</label>
  <textarea id="note" name="note" rows="3" maxlength="${MAX_NOTE_LENGTH}"></textarea>
  <div><button name="decision" value="approve">Let it go on</button>
  <button name="decision" value="refuse">Stop the agent</button></div>
</form>`;
}

const document = (body: string): string => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Webcrawler: your approval</title>
<style>
  body { font: 16px/1.5 system-ui, sans-serif; margin: 2rem auto; max-width: 64rem; padding: 0 1rem; color: #111827; }
  h2 { margin-top: 1.5rem; font-size: 1.15rem; }
  code { overflow-wrap: anywhere; }
  .scroll { overflow-x: auto; max-height: 50vh; border: 1px solid #d1d5db; border-radius: 6px; }
  table { border-collapse: collapse; width: 100%; font-size: .9rem; }
  th, td { text-align: left; padding: .35rem .6rem; border-bottom: 1px solid #e5e7eb; vertical-align: top; }
  .warning { background: #fef3c7; border-left: 4px solid #b45309; padding: .6rem .8rem; }
  form { display: flex; gap: .8rem; margin: 1.5rem 0; }
  form.note { flex-direction: column; }
  form.note div { display: flex; gap: .8rem; }
  textarea { font: inherit; padding: .5rem; border: 1px solid #6b7280; border-radius: 6px; }
  button { font: inherit; padding: .5rem 1.2rem; border-radius: 6px; border: 1px solid #6b7280; background: #fff; cursor: pointer; }
  button[value=approve] { background: #15803d; border-color: #15803d; color: #fff; }
</style></head><body>${body}</body></html>`;

export function questionPage(question: ApprovalQuestion, path: string): string {
  return document(`${describe(question)}\n${answerForm(question, path)}`);
}

export const thanksPage = (message: string): string => document(`<h1>${escapeHtml(message)}</h1>`);
