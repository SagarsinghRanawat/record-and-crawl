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

interface RunnerState {
  job: Job | null;
  control: JobControl | undefined;
  started: number;
}

function isBusy(state: RunnerState): boolean {
  const { job } = state;
  return !!job && (job.phase === "running" || job.phase === "checking" || job.phase === "replaying");
}

function jobContextFor(state: RunnerState, mine: number): JobContext {
  // Only this job's own updates land, even after a later job has replaced it.
  const update: JobContext["update"] = (patch) => {
    if (state.job && state.started === mine) state.job = { ...state.job, ...patch };
  };
  return {
    update,
    attach(c, whileRunning) {
      state.control = c;
      return whileRunning.finally(() => {
        if (state.control === c) state.control = undefined;
      });
    },
  };
}

function startJob(state: RunnerState, j: Omit<Job, "startedAt">, work: (ctx: JobContext) => Promise<void>): Job {
  if (isBusy(state)) throw new JobRefused("busy", "Something is already running. Finish or stop it first.");
  const mine = ++state.started;
  const job: Job = { ...j, startedAt: new Date().toISOString() };
  state.job = job;
  state.control = undefined;
  const ctx = jobContextFor(state, mine);
  work(ctx).catch((e: unknown) => ctx.update({ phase: "failed", message: (e as Error).message }));
  return state.job ?? job; // what the work's synchronous part made of it (the Recording folder's id), as before
}

async function stopJob(state: RunnerState): Promise<Job | null> {
  if (!state.control) throw new JobRefused("idle", "Nothing to stop.");
  await state.control.stop();
  return state.job;
}

async function focusJob(state: RunnerState): Promise<void> {
  if (!state.control?.focus) throw new JobRefused("no-window", "No Recording window is open.");
  await state.control.focus();
}

async function closeJobs(state: RunnerState): Promise<void> {
  try {
    await state.control?.stop();
  } catch {
    // shutting down: nothing to report to
  }
}

export function createJobRunner(): JobRunner {
  const state: RunnerState = { job: null, control: undefined, started: 0 };
  return {
    state: () => state.job,
    busy: () => isBusy(state),
    inUse: (id) => isBusy(state) && state.job?.id === id,
    start: (j, work) => startJob(state, j, work),
    stop: () => stopJob(state),
    focus: () => focusJob(state),
    page: () => state.control?.page,
    forget(id) {
      if (state.job?.id === id && !isBusy(state)) state.job = null;
    },
    close: () => closeJobs(state),
  };
}
