/**
 * Runs a script on a page in a JavaScript world of its own (Chrome calls it an isolated world). It shares the page's
 * elements with the website but none of its JavaScript, so the website cannot change what the script's functions answer.
 */
import type { CDPSession } from "playwright";

export interface IsolatedScript {
  /** The world's name: scripts that name the same one share it. */
  world: string;
  /** JavaScript whose value is the answer. */
  expression: string;
}

export async function evaluateIsolated(cdp: CDPSession, { world, expression }: IsolatedScript): Promise<unknown> {
  const { frameTree } = await cdp.send("Page.getFrameTree");
  const { executionContextId } = await cdp.send("Page.createIsolatedWorld", { frameId: frameTree.frame.id, worldName: world });
  const answer = await cdp.send("Runtime.evaluate", { expression, contextId: executionContextId, returnByValue: true });
  const problem = answer.exceptionDetails;
  if (problem) throw new Error(`The page could not be read: ${problem.exception?.description ?? problem.text}`);
  return answer.result.value;
}
