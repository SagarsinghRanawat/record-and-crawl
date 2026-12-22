/**
 * A small page on this computer where the person, and not the model, approves something: a Workflow after its Watch
 * replay, or a Next-page control that leads to another website. Everything it shows that came from a website is shown
 * as plain text.
 *
 * It listens on 127.0.0.1 only. Its address holds a secret made for this one question, so nothing that does not have the
 * address can read it or answer; whoever opens it must give that address to the person only, never to the model.
 */
import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { MAX_NOTE_LENGTH, questionPage, thanksPage, type ApprovalQuestion } from "./approval-html.js";

export type { ApprovalQuestion } from "./approval-html.js";

/** The person's answer. `approved` is false for the other button, and for a page closed unanswered. */
export interface Answer {
  approved: boolean;
  /** What they wrote to the agent, at a check-in. Their own words, not a website's. */
  note?: string;
}

export interface ApprovalPage {
  /** For the person only. */
  url: string;
  answer: Promise<Answer>;
  /** Stops the page. A question still open counts as not approved. */
  close(): Promise<void>;
}

/** A note of MAX_NOTE_LENGTH characters, each sent as up to 4 escaped bytes, and the decision. */
const MAX_BODY_BYTES = MAX_NOTE_LENGTH * 12 + 256;

export async function openApprovalPage(question: ApprovalQuestion): Promise<ApprovalPage> {
  const path = `/${randomBytes(24).toString("base64url")}`;
  let settle!: (answer: Answer) => void;
  const answered = new Promise<Answer>((resolve) => {
    settle = resolve;
  });
  let isAnswered = false;
  const answer = (given: Answer) => {
    isAnswered = true;
    settle(given);
  };

  const server = createServer((req, res) => {
    const origin = originOf(server);
    // The Host check stops another website from reaching this page through a name it points at 127.0.0.1.
    if (`http://${req.headers.host}` !== origin || req.url !== path) return send(res, 404, "Not found");
    if (isAnswered) return send(res, 410, thanksPage("This question has been answered. You can close this page."));
    if (req.method === "GET") return send(res, 200, questionPage(question, path));
    if (req.method !== "POST" || req.headers.origin !== origin) return send(res, 403, "Not allowed");
    readDecision(req).then(
      (given) => {
        if (isAnswered || !given) return send(res, 400, "Unknown answer");
        answer(given);
        send(res, 200, thanksPage(thanks(question, given.approved)));
      },
      () => send(res, 400, "Unknown answer"),
    );
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject).listen(0, "127.0.0.1", resolve);
  });
  return { url: `${originOf(server)}${path}`, answer: answered, close: () => closeServer(server, () => settle({ approved: false })) };
}

function thanks(question: ApprovalQuestion, approved: boolean): string {
  if (question.kind === "check-in") return approved ? "The agent goes on. You can close this page." : "The agent was stopped. You can close this page.";
  return approved ? "Approved. You can close this page." : "Not approved. You can close this page.";
}

const originOf = (server: Server): string => `http://127.0.0.1:${(server.address() as AddressInfo | null)?.port ?? 0}`;

async function readDecision(req: IncomingMessage): Promise<Answer | undefined> {
  let body = "";
  for await (const chunk of req) {
    body += String(chunk);
    if (body.length > MAX_BODY_BYTES) throw new Error("The answer is too long.");
  }
  const form = new URLSearchParams(body);
  const decision = form.get("decision");
  if (decision !== "approve" && decision !== "refuse") return undefined;
  const note = form.get("note")?.trim().slice(0, MAX_NOTE_LENGTH);
  return note && decision === "approve" ? { approved: true, note } : { approved: decision === "approve" };
}

function send(res: ServerResponse, status: number, body: string): void {
  res.writeHead(status, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    // No scripts and nothing loaded from anywhere, and no other page may frame it to steal a click.
    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
    "referrer-policy": "same-origin",
    "x-content-type-options": "nosniff",
  });
  res.end(body);
}

function closeServer(server: Server, onClosed: () => void): Promise<void> {
  onClosed();
  return new Promise((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  });
}
