/**
 * The toolbar's own JavaScript world in every page of a Recording (Chrome calls it an isolated world, and runs browser
 * extensions in one). It shares the page's elements with the website but none of its JavaScript: the website cannot
 * see or call anything in here, and whatever it does to the built-in functions stays on its own side.
 *
 * Playwright's addInitScript and exposeBinding work in the website's world, so this uses the browser's protocol. Frames
 * inside a page get nothing: a Recording follows the page itself, and messages are taken from its top frame only.
 */
import { z } from "zod";
import type { BrowserContext, CDPSession, Page } from "playwright";

const WORLD = "webcrawler-recorder";
const BINDING = "__wcSend";

export interface ToolbarWorld {
  /** Puts the toolbar on a page. Pop-ups get it by themselves; a page opened by us is attached before it is used. */
  attach(page: Page): Promise<void>;
  /** Calls one of the toolbar's functions (`__wcToolbar` in recorder.js) and returns its answer. */
  ask(page: Page, name: ToolbarFunction, arg?: unknown): Promise<unknown>;
}

export type ToolbarFunction = "agentMark" | "inspect" | "viewport" | "refreshCoach";

interface WorldOptions {
  script: string;
  onMessage: (page: Page, raw: unknown) => Promise<unknown>;
}

/** One page's world. `contextId` changes with every document the page opens. */
interface PageWorld {
  cdp: CDPSession;
  topFrameId: string;
  contextId: number | undefined;
}

const Call = z.object({ id: z.int(), message: z.unknown() });
const FrameOfContext = z.object({ frameId: z.string() });

/** Gives the toolbar a channel that returns answers; the browser's own binding only sends text one way. */
const CHANNEL_SCRIPT = `
  if (window.top === window && !window.__wcAnswer) {
    const waiting = new Map();
    const post = window.${BINDING};
    let lastId = 0;
    window.__wcChannel = (message) => new Promise((resolve, reject) => {
      lastId += 1;
      waiting.set(lastId, { resolve, reject });
      post(JSON.stringify({ id: lastId, message }));
    });
    window.__wcAnswer = (id, answer) => {
      const call = waiting.get(id);
      waiting.delete(id);
      if (!call) return;
      if (answer.error) call.reject(new Error(answer.error));
      else call.resolve(answer.value);
    };
  }
`;

export function openToolbarWorld(context: BrowserContext, opts: WorldOptions): ToolbarWorld {
  const worlds = new Map<Page, Promise<PageWorld>>();
  const worldOf = (page: Page): Promise<PageWorld> => {
    const known = worlds.get(page);
    if (known) return known;
    const opening = openPageWorld(context, page, opts);
    worlds.set(page, opening);
    page.on("close", () => worlds.delete(page));
    return opening;
  };
  context.on("page", (page) => {
    worldOf(page).catch(() => undefined); // the pop-up closed before the toolbar reached it
  });
  return {
    attach: async (page) => {
      await worldOf(page);
    },
    ask: async (page, name, arg) => askToolbar(await worldOf(page), name, arg),
  };
}

async function openPageWorld(context: BrowserContext, page: Page, opts: WorldOptions): Promise<PageWorld> {
  const cdp = await context.newCDPSession(page);
  const { frameTree } = await cdp.send("Page.getFrameTree");
  const world: PageWorld = { cdp, topFrameId: frameTree.frame.id, contextId: undefined };
  followContext(world);
  cdp.on("Runtime.bindingCalled", (call) => {
    if (call.name !== BINDING || call.executionContextId !== world.contextId) return;
    void answerCall(world, call.payload, (raw) => opts.onMessage(page, raw));
  });
  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");
  await cdp.send("Runtime.addBinding", { name: BINDING, executionContextName: WORLD });
  // `runImmediately`: a pop-up has its first document before we hear of it.
  const source = `${CHANNEL_SCRIPT}\n${opts.script}`;
  await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source, worldName: WORLD, runImmediately: true });
  return world;
}

/** Keeps `contextId` on the toolbar's world in the page's top frame, as documents come and go. */
function followContext(world: PageWorld): void {
  world.cdp.on("Runtime.executionContextCreated", ({ context }) => {
    const frame = FrameOfContext.safeParse(context.auxData);
    if (context.name === WORLD && frame.success && frame.data.frameId === world.topFrameId) world.contextId = context.id;
  });
  world.cdp.on("Runtime.executionContextDestroyed", (gone) => {
    if (gone.executionContextId === world.contextId) world.contextId = undefined;
  });
  world.cdp.on("Runtime.executionContextsCleared", () => {
    world.contextId = undefined;
  });
}

async function answerCall(world: PageWorld, payload: string, onMessage: (raw: unknown) => Promise<unknown>): Promise<void> {
  const contextId = world.contextId;
  if (contextId === undefined) return;
  const call = Call.parse(JSON.parse(payload)); // written by CHANNEL_SCRIPT, so always in this format
  const answer = await onMessage(call.message).then(
    (value) => ({ value }),
    (error: unknown) => ({ error: error instanceof Error ? error.message : String(error) }),
  );
  const expression = `window.__wcAnswer(${call.id}, ${JSON.stringify(answer)})`;
  await world.cdp.send("Runtime.evaluate", { expression, contextId }).catch(() => undefined); // the page has moved on: nobody is waiting
}

async function askToolbar(world: PageWorld, name: ToolbarFunction, arg: unknown): Promise<unknown> {
  if (world.contextId === undefined) throw new Error("The page is still loading, so the toolbar is not on it yet.");
  const expression = `window.__wcToolbar.${name}(${arg === undefined ? "" : JSON.stringify(arg)})`;
  const answer = await world.cdp.send("Runtime.evaluate", {
    expression,
    contextId: world.contextId,
    awaitPromise: true,
    returnByValue: true,
  });
  if (answer.exceptionDetails) {
    const { exception, text } = answer.exceptionDetails;
    throw new Error(`The toolbar could not do "${name}": ${exception?.description ?? text}`);
  }
  return answer.result.value;
}
