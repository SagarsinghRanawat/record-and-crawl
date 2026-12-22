/**
 * One thing at a time, and no answer later than a chat app will wait for it. Work that takes longer (a Replay, a question
 * to the person) goes on in the background, and the agent collects its result with `wait`.
 */
import { setTimeout as sleep } from "node:timers/promises";
import { Refusal } from "./refusal.js";

interface Turn<T> {
  name: string;
  abort: AbortController;
  /** Never rejects, so a result nobody has collected yet is not an unhandled error. */
  outcome: Promise<{ ok: true; value: T } | { ok: false; error: unknown }>;
}

export class Turns<T> {
  private turn: Turn<T> | undefined;

  /** `answerWithinMs`: below the time limit of the strictest chat app (Codex: 60 seconds). */
  constructor(private readonly answerWithinMs = 45_000) {}

  async take(name: string, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (this.turn) throw new Refusal(`Not now: ${this.turn.name} is not finished. Call "wait" for its result, or "stop" to end it.`);
    const abort = new AbortController();
    const outcome = work(abort.signal).then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    this.turn = { name, abort, outcome };
    return this.result();
  }

  /** The result of what is running; a Refusal that says so while it is still running. */
  async result(): Promise<T> {
    const { turn } = this;
    if (!turn) throw new Refusal("Nothing is running.");
    const done = await Promise.race([turn.outcome, sleep(this.answerWithinMs, undefined, { ref: false })]);
    if (!done) throw new StillRunning(turn.name);
    if (this.turn === turn) this.turn = undefined;
    if (!done.ok) throw done.error;
    return done.value;
  }

  /** Ends what is running and waits until it has. `release`: lets go of what the work waits for without watching its signal. */
  async stop(release: () => void): Promise<void> {
    this.turn?.abort.abort();
    release();
    await this.turn?.outcome;
    this.turn = undefined;
  }
}

/** Not a failure: the work goes on. */
export class StillRunning extends Error {
  override name = "StillRunning";
  constructor(name: string) {
    super(`Still going: ${name}. Call "wait" for the result.`);
  }
}
