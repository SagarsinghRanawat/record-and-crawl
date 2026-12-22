/** Asks the person something on a local page in their own browser. The model never sees the page's address. */
import { openApprovalPage, type Answer, type ApprovalQuestion } from "./approval-page.js";

export interface Person {
  /** True only when they pressed Approve. `signal` withdraws the question, which counts as no. */
  approves(question: ApprovalQuestion, signal?: AbortSignal): Promise<boolean>;
  /** Their whole answer, with a note to the agent when they wrote one. `signal` withdraws it, which counts as no. */
  answers(question: ApprovalQuestion, signal?: AbortSignal): Promise<Answer>;
  /** Opens a page they asked to see. */
  show(url: string): void;
}

/** `openForPerson` opens the address where the person will see it, such as their default browser. */
export function personAt(openForPerson: (url: string) => void, show = openForPerson): Person {
  const answers: Person["answers"] = async (question, signal) => {
    if (signal?.aborted) return { approved: false };
    const page = await openApprovalPage(question);
    const withdraw = () => void page.close();
    signal?.addEventListener("abort", withdraw);
    openForPerson(page.url);
    try {
      return await page.answer;
    } finally {
      signal?.removeEventListener("abort", withdraw);
      // Left open a moment, so the person still gets to read that their answer arrived.
      setTimeout(withdraw, 3_000).unref();
    }
  };
  return { answers, show, approves: async (question, signal) => (await answers(question, signal)).approved };
}
