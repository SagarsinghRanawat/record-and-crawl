/** A chat app without an LLM: the tools as a chat app calls them, and a person who answers on the approval page. */
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { launchBrowser } from "@webcrawler/executor";
import { expect } from "vitest";
import { createChatTools, personAt, type ChatTools } from "../src/index.js";

/** Long enough for any tool on a slow computer: an answer is "Still going" only in the tests that ask for that. */
const SLOW_COMPUTER_MS = 110_000;

export interface Answer {
  text: string;
  isError: boolean;
}

export interface Chat {
  call(tool: string, args?: Record<string, unknown>): Promise<Answer>;
  /** Like `call`, and fails the test when the tool refuses. */
  ok(tool: string, args?: Record<string, unknown>): Promise<string>;
  toolNames(): Promise<string[]>;
  /** What the person was shown, one entry for each question. */
  questions: string[];
  /** Addresses of the pages opened for the person to look at. */
  shown: string[];
  /** What the person presses next, and writes to the agent at a check-in. "nothing" leaves the page open. */
  person: { presses: "Approve" | "Do not approve" | "Let it go on" | "Stop the agent" | "nothing"; writes?: string };
  close(): Promise<void>;
}

export async function openChat(recordingsDir: string, opts: { answerWithinMs?: number; checkInEvery?: number } = {}): Promise<Chat> {
  const browser = await launchBrowser({ headless: true });
  const questions: string[] = [];
  const shown: string[] = [];
  const person: Chat["person"] = { presses: "Approve" };
  const answerQuestion = async (url: string) => {
    const page = await browser.newPage();
    await page.goto(url);
    questions.push(await page.locator("body").innerText());
    if (person.presses === "nothing") return;
    if (person.writes) await page.getByLabel("Tell the agent").fill(person.writes);
    await page.getByRole("button", { name: person.presses, exact: true }).click();
    await page.close();
  };
  const answers: Promise<void>[] = [];
  const atTheComputer = personAt((url) => void answers.push(answerQuestion(url)), (url) => void shown.push(url));
  const tools: ChatTools = createChatTools({ recordingsDir, headless: true, person: atTheComputer, answerWithinMs: SLOW_COMPUTER_MS, ...opts });
  const [appSide, serverSide] = InMemoryTransport.createLinkedPair();
  await tools.server().connect(serverSide);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(appSide);

  const call = async (name: string, args: Record<string, unknown> = {}): Promise<Answer> => {
    const result = await client.callTool({ name, arguments: args }, { timeout: 120_000 });
    const text = result.content.map((part) => (part.type === "text" ? part.text : `(${part.type})`)).join("\n");
    return { text, isError: result.isError === true };
  };
  return {
    call,
    async ok(tool, args) {
      const answer = await call(tool, args);
      if (answer.isError) throw new Error(`${tool} was refused: ${answer.text}`);
      return answer.text;
    },
    toolNames: async () => (await client.listTools()).tools.map((tool) => tool.name),
    questions,
    shown,
    person,
    async close() {
      // The person's page may still be opening, on a slow computer: closing the browser under it would fail the run.
      await Promise.all(answers);
      await client.close();
      await tools.close();
      await browser.close();
    },
  };
}

/** One selector for the marked List and for each Field, by its name. */
export interface Selectors {
  list?: string;
  fields: Readonly<Record<string, string>>;
}

/** The two steps before approval: a Proposal that is accepted, then the Watch replay. Returns what the Watch replay says. */
export async function proposeAndWatch(chat: Chat, id: string, { list, fields }: Selectors): Promise<string> {
  const named = Object.entries(fields).map(([name, selector]) => ({ name, selector }));
  await chat.ok("propose_selectors", { id, list, fields: named });
  return chat.ok("watch_replay", { id });
}

/** The reference of the first outline line that matches. */
export function refOf(outline: string, line: RegExp): string {
  const found = outline.split("\n").find((text) => line.test(text));
  const ref = found && /\[(e\d+)\]/.exec(found)?.[1];
  if (!ref) throw new Error(`No line matches ${line} in:\n${outline}`);
  return ref;
}

/** The same, for a line that may show up a moment after the page: looks again until it is there, as an agent does. */
export async function refOnceShown(chat: Chat, line: RegExp): Promise<string> {
  await expect.poll(() => chat.ok("look"), { timeout: 10_000 }).toMatch(line);
  return refOf(await chat.ok("look"), line);
}
