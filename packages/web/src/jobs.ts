/**
 * The web server's job runner: one job at a time (a Recording, the tutorial or a Replay), its state for the page, and a
 * Stop that works the same for every kind. A job's work runs in the background; once it has something that can be
 * stopped (a browser window, an abort signal) it hands the runner a control for it.
 */
import type { Page } from "playwright";

export interface Job {
  kind: "record" | "tutorial" | "replay";
  /** Recording folder (record, replay). */
  id?: string;
  title: string;
  phase: "running" | "checking" | "replaying" | "done" | "failed";
  message: string;
  startedAt: string;
}

/** What the runner can do to a running job once its work has set it up. */
export interface JobControl {
  stop(): unknown;
  /** Brings its browser window to the front, if it has one. */
  focus?(): Promise<void>;
  /** Its browser page, if it has one (tests drive it). */
  page?: Page;
}

/** What a job's work can do while it runs. */
export interface JobContext {
  update(patch: Partial<Omit<Job, "kind" | "startedAt">>): void;
  /** Makes the job stoppable (and focusable) through `control` until `whileRunning` settles; returns its result. */
  attach<T>(control: JobControl, whileRunning: Promise<T>): Promise<T>;
}

/** Why the runner refused: `busy` (a job is running), `idle` (nothing to stop), `no-window` (nothing to focus). */
export class JobRefused extends Error {
  constructor(
    readonly reason: "busy" | "idle" | "no-window",
    message: string,
  ) {
    super(message);
  }
}

export interface JobRunner {
  /** The current job, if any (the finished one stays until the next starts). */
  state(): Job | null;
  /** True while a job runs. */
  busy(): boolean;
  /** True while a job runs on this Recording folder. */
  inUse(id: string): boolean;
  /** Starts a job and runs `work` in the background; a thrown error ends it as failed. Refused while one runs. */
  start(
    job: Omit<Job, "startedAt">,
    work: (ctx: JobContext) => Promise<void>,
  ): Job;
  /** Stops the running job, whatever its kind. Refused when there is nothing to stop. */
  stop(): Promise<Job | null>;
  focus(): Promise<void>;
  /** The browser page of the running job, if it has one. */
  page(): Page | undefined;
  /** Forgets a finished job on a Recording folder that has just been deleted. */
  forget(id: string): void;
  /** Stops the running job, if any, ignoring errors (server shutdown). */
  close(): Promise<void>;
}

export function createJobRunner(): JobRunner {
  let job: Job | null = null;
  let control: JobControl | undefined;
  let started = 0;

  const busy = () =>
    !!job &&
    (job.phase === "running" ||
      job.phase === "checking" ||
      job.phase === "replaying");

  return {
    state: () => job,
    busy,
    inUse: (id) => busy() && job?.id === id,

    start(j, work) {
      if (busy())
        throw new JobRefused(
          "busy",
          "Something is already running. Finish or stop it first.",
        );
      const mine = ++started;
      job = { ...j, startedAt: new Date().toISOString() };
      control = undefined;
      // Only this job's own updates land, even after a later job has replaced it.
      const update: JobContext["update"] = (patch) => {
        if (job && started === mine) job = { ...job, ...patch };
      };
      const ctx: JobContext = {
        update,
        attach(c, whileRunning) {
          control = c;
          return whileRunning.finally(() => {
            if (control === c) control = undefined;
          });
        },
      };
      work(ctx).catch((e: unknown) =>
        update({ phase: "failed", message: (e as Error).message }),
      );
      return job;
    },

    async stop() {
      if (!control) throw new JobRefused("idle", "Nothing to stop.");
      await control.stop();
      return job;
    },

    async focus() {
      if (!control?.focus)
        throw new JobRefused("no-window", "No recording window is open.");
      await control.focus();
    },

    page: () => control?.page,

    forget(id) {
      if (job?.id === id && !busy()) job = null;
    },

    async close() {
      try {
        await control?.stop();
      } catch {
        /* shutting down */
      }
    },
  };
}
