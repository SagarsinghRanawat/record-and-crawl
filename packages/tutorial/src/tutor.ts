/**
 * Guided recorder tutorial: runs the real recorder on the fixture site with a coach that walks through each lesson step
 * by step, checks every mark against the lesson's answer key, refuses wrong marks with an explanation (blocking), and
 * at the end of a lesson replays the recording and shows what the crawler extracted.
 */
import { launchBrowser, type RecordValues } from "@webcrawler/executor";
import { startRecording, type Coach, type CoachView, type MarkEvent, type RecordingSession } from "@webcrawler/recorder";
import type { Annotations, RecordedAction, Recording } from "@webcrawler/recordings";
import type { Browser, Page } from "playwright";
import { FIELD_NAMES, lessons, type FieldStep, type Lesson } from "./lessons.js";

/** What the tutorial reads from the Unattended test run at the end of each lesson. */
export interface TutorialCheckResult {
  ok: boolean;
  records: RecordValues[];
  /** Highest page number the Replay reached. */
  pages: number;
  /** Why the check failed, in plain words. */
  error?: string;
}

/** Runs the Unattended test on a lesson's Recording; callers pass the CLI's `checkRecording`. */
export type TutorialCheck = (
  bundle: Recording,
  opts: { browser: Browser; maxRecords: number; onProgress: (p: { page: number; records: number }) => void },
) => Promise<TutorialCheckResult>;

export interface TutorialOptions {
  /** Base URL of a running fixture site. */
  siteUrl: string;
  outDir: string;
  /** Replays each lesson's Recording and compares the Items with the marked values. */
  check: TutorialCheck;
  headless?: boolean;
  channel?: string;
  /** Lesson to start at (0-based). */
  startLesson?: number;
  /** Tests only: keeps the toolbar reachable by automated tests (see RecordOptions.openToolbarForTests). */
  openToolbarForTests?: boolean;
}

export interface TutorialSummary {
  /** Ids of lessons whose recording replayed correctly. */
  completed: string[];
  total: number;
  dir: string;
}

export interface TutorialHandle {
  page: Page;
  done: Promise<TutorialSummary>;
  /** Brings the tutorial window to the front. */
  focus(): Promise<void>;
  /** Where the learner is (tests). */
  position(): { lesson: string; step: Step["kind"] };
}

type Step =
  | { kind: "walk" }
  | { kind: "list" }
  | { kind: "field"; field: FieldStep }
  | { kind: "next" }
  | { kind: "finish" }
  | { kind: "result" };

function stepsFor(l: Lesson): Step[] {
  return [
    ...(l.walk ? [{ kind: "walk" } as const] : []),
    { kind: "list" },
    ...l.fields.map((field) => ({ kind: "field", field }) as const),
    { kind: "next" },
    { kind: "finish" },
    { kind: "result" },
  ];
}

const quote = (v: string | null | undefined) => `“${String(v ?? "").replace(/\s+/g, " ").trim().slice(0, 60)}”`;
const singular = (noun: string) => noun.replace(/s$/, "");

export async function startTutorial(opts: TutorialOptions): Promise<TutorialHandle> {
  const all = lessons();
  let li = opts.startLesson ?? 0;
  let steps = stepsFor(all[li]!);
  let si = 0;
  let feedback: CoachView["feedback"];
  let result: { view: CoachView; passed: boolean } | null = null;
  let restarting = false;
  const completed = new Set<string>();
  let replayBrowser: Promise<Browser> | undefined;
  const headlessBrowser = () =>
    (replayBrowser ??= launchBrowser(opts.channel ? { headless: true, channel: opts.channel } : { headless: true }));

  const lesson = () => all[li]!;
  const step = () => steps[si]!;
  const url = (path: string) => new URL(path, opts.siteUrl).toString();
  const pathOf = (u: string) => {
    try {
      return new URL(u).pathname;
    } catch {
      return "";
    }
  };

  function stepText(s: Step): string {
    const l = lesson();
    switch (s.kind) {
      case "walk":
        return l.walk!.text;
      case "list":
        return l.listText;
      case "field":
        return s.field.text;
      case "next":
        return l.next ? l.next.text : l.noNextText!;
      case "finish":
        return (
          `Last step. The dedupe key (in the toolbar) is what makes each ${singular(l.noun)} unique, so later runs skip the ones already saved. ` +
          "It was set to “document_url” for you, because every document has its own link. Press “Finish recording”."
        );
      case "result":
        return "";
    }
  }

  /** What the panel points at for a step: the toolbar button to press first, then the element to click. */
  function pointFor(s: Step): CoachView["point"] {
    const l = lesson();
    switch (s.kind) {
      case "walk":
        return { mode: "record", targets: [l.walk!.target] };
      case "list":
        return { mode: "list", targets: l.listTargets };
      case "field":
        return { mode: "field", targets: [s.field.target] };
      case "next":
        return l.next ? { mode: "next", targets: [l.next.target] } : undefined;
      case "finish":
        return { ui: "finish" };
      case "result":
        return { center: true };
    }
  }

  function view(): CoachView {
    const l = lesson();
    const s = step();
    if (s.kind === "result" && result) return result.view;
    const counted = steps.length - 1; // the result is not a step
    const text = si === 0 ? `${l.intro}\n\n${stepText(s)}` : stepText(s);
    const buttons: CoachView["buttons"] = [];
    if (s.kind === "next" && !l.next) buttons.push({ id: "no-next", label: "There is no next page", primary: true });
    buttons.push({ id: "retry", label: "Start this lesson again" });
    const v: CoachView = { title: `Tutorial · Lesson ${li + 1} of ${all.length}: ${l.title}`, progress: `Step ${si + 1} of ${counted}`, text, buttons };
    if (feedback) v.feedback = feedback;
    const point = pointFor(s);
    if (point) v.point = point;
    return v;
  }

  const show = (fb?: CoachView["feedback"]) => {
    feedback = fb;
    void session.setCoach(view());
  };
  const advance = (text: string) => {
    si += 1;
    show({ tone: "ok", text: `✓ ${text}` });
  };
  const refuse = (text: string) => {
    show({ tone: "error", text });
    return text;
  };

  async function restartLesson(index: number, fb?: CoachView["feedback"]) {
    restarting = true;
    li = index;
    steps = stepsFor(lesson());
    si = 0;
    result = null;
    feedback = fb;
    try {
      await session.setCoach(view());
      await session.restart(url(lesson().startPath));
    } finally {
      restarting = false;
    }
  }

  // ── Checks ────────────────────────────────────────────────────────────────

  const accepts = (field: string, raw: string | null | undefined) => raw != null && lesson().rows.some((r) => r[field]?.(raw) ?? false);
  const detect = (raw: string | null | undefined) => Object.keys(FIELD_NAMES).filter((f) => accepts(f, raw));

  function checkList(mark: Extract<MarkEvent, { kind: "list" }>): string | undefined {
    const l = lesson();
    if (mark.meta.sameItem) {
      return refuse(
        `Both clicks were in the same ${singular(l.noun)}. Click the same kind of value in two different ${l.noun}: for example the date of the first one and the date of the second one.`,
      );
    }
    if (!l.counts.includes(mark.value.count)) {
      return refuse(
        `That matched ${mark.value.count} entries, but this page has ${l.counts[0]}. Click the same kind of value (like the date) in two different ${l.noun}.`,
      );
    }
    advance(
      `Found ${mark.value.count} ${l.noun} on this page: each dashed box is one ${singular(l.noun)}, and boxes 1 and 2 are the ones you clicked. Whatever you mark inside them will be taken from every box.`,
    );
    return undefined;
  }

  function checkField(mark: Extract<MarkEvent, { kind: "field" }>, s: FieldStep, annotations: Annotations): string | undefined {
    const f = mark.value;
    if (!f.inItem) {
      return refuse(`Click inside box 1 or box 2 (the ${lesson().noun} you marked), so the same spot can be found in every ${singular(lesson().noun)}.`);
    }
    if (f.field !== s.field) {
      if (detect(f.rawValue).includes(s.field)) return refuse(`This is the ${s.label}: choose “${s.field}” in the Field box, then press Save field.`);
      if (annotations.fields.some((x) => x.field === f.field)) return refuse(`${f.field} is already saved. ${s.text}`);
      return refuse(`Not quite. ${s.text}`);
    }
    if (!accepts(s.field, f.rawValue)) {
      const other = detect(f.rawValue)[0];
      if (other) {
        const hrefHint = f.attribute === "href" && s.field !== "document_url" ? " Set “Value from” to “text”." : "";
        return refuse(`That value (${quote(f.rawValue)}) is the ${FIELD_NAMES[other]}, not the ${s.label}.${hrefHint}`);
      }
      return refuse(`That value (${quote(f.rawValue)}) is not the ${s.label}. ${s.hint ?? s.text}`);
    }
    const i = f.itemIndex ?? 0;
    if (!accepts(s.field, f.otherItemRawValue)) {
      return refuse(
        `That works for box ${i + 1}, but in box ${2 - i} it finds ${f.otherItemRawValue == null ? "nothing" : quote(f.otherItemRawValue)}, so it would not work for the other ${lesson().noun}. ${s.hint ?? "Click a different element, or use “Parent ↑”."}`,
      );
    }
    const [r1, r2] = i === 0 ? [f.rawValue, f.otherItemRawValue] : [f.otherItemRawValue, f.rawValue];
    advance(`${s.field}: box 1 ${quote(r1)} · box 2 ${quote(r2)}. ${s.praise ?? "The same rule found the value in both boxes."}`);
    return undefined;
  }

  function checkNext(mark: Extract<MarkEvent, { kind: "nextPage" }>): string | undefined {
    const l = lesson();
    if (!l.next) return refuse(`This list has only one page, so there is no Next control to mark. ${l.noNextText}`);
    if (!l.next.matches(mark.value.fingerprint)) return refuse(`That is not the Next control. ${l.next.text}`);
    advance("Next page marked. After each page the crawler clicks it, until it disappears or is disabled.");
    return undefined;
  }

  // ── Coach hooks ───────────────────────────────────────────────────────────

  const coach: Coach = {
    onMark(mark, annotations) {
      if (mark.kind === "dedupeKey") return undefined;
      const s = step();
      const l = lesson();
      if (s.kind === "walk") return refuse(`First get to the list. ${l.walk!.text}`);
      if (pathOf(session.page.url()) !== l.listPath) return refuse("Marks only count on the list page. Press “Start this lesson again” to go back to it.");
      if (s.kind === "list" && mark.kind === "list") return checkList(mark);
      if (s.kind === "field" && mark.kind === "field") return checkField(mark, s.field, annotations);
      if (s.kind === "next" && mark.kind === "nextPage") return checkNext(mark);
      if (s.kind === "next" && mark.kind === "list" && !l.next) return refuse(`The list is already marked. ${l.noNextText}`);
      if (s.kind === "finish") return refuse("Everything is marked. Press “Finish recording”.");
      if (s.kind === "result") return refuse("This lesson is done: use the buttons in this panel.");
      return refuse(`Not yet. ${stepText(s)}`);
    },

    onAction(action: RecordedAction) {
      if (restarting || action.step.type !== "click") return;
      const s = step();
      if (s.kind === "walk") {
        if (action.step.interactive === false) {
          show({ tone: "info", text: "That click landed on plain text, not on a link or button, so it does nothing. Recordings ignore clicks like this." });
        } else if (!/company filings/i.test(action.label ?? "")) {
          show({ tone: "info", text: `${quote(action.label)} does not lead to the filings. Look for the “Company filings” tile.` });
        }
        return;
      }
      if (s.kind === "result") return;
      show({
        tone: "info",
        text:
          "That click was recorded as part of the route, because the toolbar is in Record mode. To mark something, press a “Mark …” button first. " +
          "If the page changed, press “Start this lesson again”.",
      });
    },

    async onFinish(bundle: Recording) {
      const s = step();
      if (s.kind === "result") return "This lesson is done: use the buttons in the tutorial panel.";
      if (s.kind !== "finish") return refuse(`Not finished yet. ${stepText(s)}`);
      const busy = (text: string) => show({ tone: "busy", text: `Checking: the crawler is replaying your recording on its own.
${text}` });
      busy("Starting…");
      let last = "";
      const check = await opts.check(bundle, {
        browser: await headlessBrowser(),
        maxRecords: 1_000,
        onProgress: ({ page, records }) => {
          const text = `Page ${page} · ${records} ${records === 1 ? singular(lesson().noun) : lesson().noun} found`;
          if (text !== last) busy((last = text));
        },
      });
      result = resultView(check, bundle);
      if (result.passed) completed.add(lesson().id);
      si = steps.length - 1;
      show();
      return undefined;
    },

    onButton(id: string) {
      const s = step();
      if (id === "retry") void restartLesson(li, { tone: "info", text: "Lesson restarted." });
      else if (id === "no-next" && s.kind === "next" && !lesson().next) {
        advance("Right: nothing to mark. The crawler reads this one page and stops.");
      } else if (id === "next-lesson" && s.kind === "result" && result?.passed && li + 1 < all.length) void restartLesson(li + 1);
      else if (id === "finish-tutorial") void session.stop();
    },
  };

  function resultView(check: TutorialCheckResult, bundle: Recording): { view: CoachView; passed: boolean } {
    const l = lesson();
    const exp = l.expected;
    const n = check.records.length;
    const passed = check.ok && n === exp.records && check.pages === exp.pages;
    const columns = bundle.annotations.fields.map((f) => f.field);
    const last = li + 1 >= all.length;
    const v: CoachView = {
      title: `Tutorial · Lesson ${li + 1} of ${all.length}: result`,
      progress: passed ? "Lesson complete" : "Not quite",
      text: `The crawler replayed your recording on its own and found ${n} ${l.noun} on ${check.pages} page${check.pages === 1 ? "" : "s"}.`,
      buttons: [],
      point: { center: true },
    };
    if (passed) {
      v.feedback = { tone: "ok", text: `✓ All ${exp.records} ${l.noun}, and your 2 marked ${l.noun} match what you marked.` };
      v.table = { columns, rows: check.records.slice(0, 5).map((r) => columns.map((c) => r[c] ?? null)) };
      v.bullets = l.recap;
      v.buttons!.push(last ? { id: "finish-tutorial", label: "Finish tutorial", primary: true } : { id: "next-lesson", label: "Next lesson", primary: true });
    } else {
      const why = check.error
        ? check.error
        : `Expected ${exp.records} ${l.noun} on ${exp.pages} page${exp.pages === 1 ? "" : "s"}. Did a click in Record mode change the page before you marked?`;
      v.feedback = { tone: "error", text: `${why}\nDo the lesson again to fix it.` };
    }
    v.buttons!.push({ id: "retry", label: "Do this lesson again" });
    return { view: v, passed };
  }

  const startOpts: Parameters<typeof startRecording>[0] = { url: url(all[li]!.startPath), outDir: opts.outDir, headless: opts.headless ?? false, coach, schema: "filings" };
  if (opts.channel) startOpts.channel = opts.channel;
  if (opts.openToolbarForTests) startOpts.openToolbarForTests = true;
  const session: RecordingSession = await startRecording(startOpts);

  // Reaching the list ends the walk; leaving the lesson's pages (e.g. opening a PDF) restarts the lesson.
  session.page.on("framenavigated", (frame) => {
    if (restarting || frame !== session.page.mainFrame()) return;
    const path = pathOf(frame.url());
    const l = lesson();
    if (step().kind === "walk" && path === l.listPath) advance(l.walk!.done);
    else if (path && path !== l.startPath && path !== l.listPath) {
      setTimeout(() => {
        void restartLesson(li, {
          tone: "error",
          text: "That click opened a different page, so the lesson started again. Clicks in Record mode are followed like a normal browser: to mark something, press a “Mark …” button in the toolbar first.",
        });
      }, 0);
    }
  });

  show();
  // Start the hidden replay browser now, so “Finish recording” does not wait for it.
  headlessBrowser().catch(() => undefined);

  const done = session.finished.then(async ({ dir }) => {
    await replayBrowser?.then((b) => b.close()).catch(() => undefined);
    return { completed: all.filter((l) => completed.has(l.id)).map((l) => l.id), total: all.length, dir };
  });

  return { page: session.page, done, focus: () => session.focus(), position: () => ({ lesson: lesson().id, step: step().kind }) };
}
