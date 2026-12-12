/**
 * Guided recorder tutorial: runs the real recorder on the Practice site with a coach that walks through each lesson step
 * by step, checks every mark against the lesson's answer key, refuses wrong marks with an explanation (blocking), and
 * at the end of a lesson runs the Unattended test on the Recording and shows what the crawler extracted.
 */
import { join } from "node:path";
import { startRecording, type Coach, type CoachView, type MarkEvent, type RecordingSession } from "@webcrawler/recorder";
import { openRecordingFolder, runUnattendedTest, type Annotations, type RecordedAction, type Recording, type ReplaySummary } from "@webcrawler/recordings";
import type { Frame, Page } from "playwright";
import { FIELD_NAMES, lessons, type FieldStep, type Lesson } from "./lessons.js";

export interface TutorialOptions {
  /** Base URL of a running Practice site. */
  siteUrl: string;
  /** Where the Recording is kept; each lesson's finished Recording and its Unattended test go in `lessons/<lesson>`. */
  outDir: string;
  headless?: boolean;
  channel?: string;
  /** Lesson to start at (0-based). */
  startLesson?: number;
  /** Tests only: keeps the toolbar reachable by automated tests (see RecordingOptions.openToolbarForTests). */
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

/** The learner's progress and the live recording session; every stage of the tutorial reads and updates this. */
interface Tutor {
  opts: TutorialOptions;
  lessons: Lesson[];
  lessonIndex: number;
  steps: Step[];
  stepIndex: number;
  feedback: CoachView["feedback"];
  result: { view: CoachView; passed: boolean } | null;
  restarting: boolean;
  completed: Set<string>;
  /** Set right after `startRecording` returns: the coach has to exist before the session does. */
  session?: RecordingSession;
}

type FieldMark = Extract<MarkEvent, { kind: "field" }>;

/** The field step being checked and the fields already saved, passed together to keep parameter lists short. */
interface FieldCheck {
  step: FieldStep;
  annotations: Annotations;
}

function sessionOf(t: Tutor): RecordingSession {
  if (!t.session) throw new Error("the tutorial has not started");
  return t.session;
}

// ── Where the learner is ──────────────────────────────────────────────────

const lesson = (t: Tutor) => t.lessons[t.lessonIndex]!;
const step = (t: Tutor) => t.steps[t.stepIndex]!;
const lessonUrl = (t: Tutor, path: string) => new URL(path, t.opts.siteUrl).toString();

function pathOf(u: string): string {
  try {
    return new URL(u).pathname;
  } catch {
    // not a URL (about:blank, a closed page): no path
    return "";
  }
}

const pages = (n: number) => `${n} page${n === 1 ? "" : "s"}`;

// ── What the panel shows ──────────────────────────────────────────────────

function stepText(t: Tutor, s: Step): string {
  const l = lesson(t);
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
        `Last step. The dedupe key (in the toolbar) is what makes each ${singular(l.noun)} unique, so later Replays skip the ones already saved. ` +
        "It was set to “document_url” for you, because every document has its own link. Press “Finish recording”."
      );
    case "result":
      return "";
  }
}

/** What the panel points at for a step: the toolbar button to press first, then the element to click. */
function pointFor(t: Tutor, s: Step): CoachView["point"] {
  const l = lesson(t);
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

function stepButtons(t: Tutor, s: Step): NonNullable<CoachView["buttons"]> {
  const buttons: NonNullable<CoachView["buttons"]> = [];
  if (s.kind === "next" && !lesson(t).next) buttons.push({ id: "no-next", label: "There is no next page", primary: true });
  buttons.push({ id: "retry", label: "Start this lesson again" });
  return buttons;
}

function view(t: Tutor): CoachView {
  const l = lesson(t);
  const s = step(t);
  if (s.kind === "result" && t.result) return t.result.view;
  const counted = t.steps.length - 1; // the result is not a step
  const text = t.stepIndex === 0 ? `${l.intro}\n\n${stepText(t, s)}` : stepText(t, s);
  const v: CoachView = {
    title: `Tutorial · Lesson ${t.lessonIndex + 1} of ${t.lessons.length}: ${l.title}`,
    progress: `Step ${t.stepIndex + 1} of ${counted}`,
    text,
    buttons: stepButtons(t, s),
  };
  if (t.feedback) v.feedback = t.feedback;
  const point = pointFor(t, s);
  if (point) v.point = point;
  return v;
}

function show(t: Tutor, feedback?: CoachView["feedback"]): void {
  t.feedback = feedback;
  void sessionOf(t).setCoach(view(t));
}

function advance(t: Tutor, text: string): void {
  t.stepIndex += 1;
  show(t, { tone: "ok", text: `✓ ${text}` });
}

function refuse(t: Tutor, text: string): string {
  show(t, { tone: "error", text });
  return text;
}

async function restartLesson(t: Tutor, index: number, feedback?: CoachView["feedback"]): Promise<void> {
  t.restarting = true;
  t.lessonIndex = index;
  t.steps = stepsFor(lesson(t));
  t.stepIndex = 0;
  t.result = null;
  t.feedback = feedback;
  try {
    await sessionOf(t).setCoach(view(t));
    await sessionOf(t).restart(lessonUrl(t, lesson(t).startPath));
  } finally {
    t.restarting = false;
  }
}

// ── Checks ────────────────────────────────────────────────────────────────

const accepts = (t: Tutor, field: string, raw: string | null | undefined) =>
  raw != null && lesson(t).rows.some((r) => r[field]?.(raw) ?? false);
const detect = (t: Tutor, raw: string | null | undefined) => Object.keys(FIELD_NAMES).filter((f) => accepts(t, f, raw));

function checkList(t: Tutor, mark: Extract<MarkEvent, { kind: "list" }>): string | undefined {
  const l = lesson(t);
  if (mark.meta.sameItem) {
    return refuse(
      t,
      `Both clicks were in the same ${singular(l.noun)}. Click the same kind of value in two different ${l.noun}: for example the date of the first one and the date of the second one.`,
    );
  }
  if (!l.counts.includes(mark.value.count)) {
    return refuse(
      t,
      `That matched ${mark.value.count} entries, but this page has ${l.counts[0]}. Click the same kind of value (like the date) in two different ${l.noun}.`,
    );
  }
  advance(
    t,
    `Found ${mark.value.count} ${l.noun} on this page: each dashed box is one ${singular(l.noun)}, and boxes 1 and 2 are the ones you clicked. Whatever you mark inside them will be taken from every box.`,
  );
  return undefined;
}

/** The mark is for a different field than the one this step asks for. */
function wrongFieldRefusal(t: Tutor, f: FieldMark["value"], check: FieldCheck): string {
  const s = check.step;
  if (detect(t, f.rawValue).includes(s.field)) return refuse(t, `This is the ${s.label}: choose “${s.field}” in the Field box, then press Save field.`);
  if (check.annotations.fields.some((x) => x.field === f.field)) return refuse(t, `${f.field} is already saved. ${s.text}`);
  return refuse(t, `Not quite. ${s.text}`);
}

/** The mark is for the right field but the value it found is not accepted. */
function wrongValueRefusal(t: Tutor, f: FieldMark["value"], s: FieldStep): string {
  const other = detect(t, f.rawValue)[0];
  if (other) {
    const hrefHint = f.attribute === "href" && s.field !== "document_url" ? " Set “Value from” to “text”." : "";
    return refuse(t, `That value (${quote(f.rawValue)}) is the ${FIELD_NAMES[other]}, not the ${s.label}.${hrefHint}`);
  }
  return refuse(t, `That value (${quote(f.rawValue)}) is not the ${s.label}. ${s.hint ?? s.text}`);
}

function checkField(t: Tutor, mark: FieldMark, check: FieldCheck): string | undefined {
  const f = mark.value;
  const s = check.step;
  if (!f.inItem) {
    return refuse(t, `Click inside box 1 or box 2 (the ${lesson(t).noun} you marked), so the same spot can be found in every ${singular(lesson(t).noun)}.`);
  }
  if (f.field !== s.field) return wrongFieldRefusal(t, f, check);
  if (!accepts(t, s.field, f.rawValue)) return wrongValueRefusal(t, f, s);
  const i = f.itemIndex ?? 0;
  if (!accepts(t, s.field, f.otherItemRawValue)) {
    return refuse(
      t,
      `That works for box ${i + 1}, but in box ${2 - i} it finds ${f.otherItemRawValue == null ? "nothing" : quote(f.otherItemRawValue)}, so it would not work for the other ${lesson(t).noun}. ${s.hint ?? "Click a different element, or use “Parent ↑”."}`,
    );
  }
  const [r1, r2] = i === 0 ? [f.rawValue, f.otherItemRawValue] : [f.otherItemRawValue, f.rawValue];
  advance(t, `${s.field}: box 1 ${quote(r1)} · box 2 ${quote(r2)}. ${s.praise ?? "The same rule found the value in both boxes."}`);
  return undefined;
}

function checkNext(t: Tutor, mark: Extract<MarkEvent, { kind: "nextPage" }>): string | undefined {
  const l = lesson(t);
  if (!l.next) return refuse(t, `This list has only one page, so there is no Next control to mark. ${l.noNextText}`);
  if (!l.next.matches(mark.value.fingerprint)) return refuse(t, `That is not the Next control. ${l.next.text}`);
  advance(t, "Next page marked. After each page the crawler clicks it, until it disappears or is disabled.");
  return undefined;
}

// ── Coach hooks ───────────────────────────────────────────────────────────

function onMark(t: Tutor, mark: MarkEvent, annotations: Annotations): string | undefined {
  if (mark.kind === "dedupeKey") return undefined;
  const s = step(t);
  const l = lesson(t);
  if (s.kind === "walk") return refuse(t, `First get to the list. ${l.walk!.text}`);
  if (pathOf(sessionOf(t).page.url()) !== l.listPath) return refuse(t, "Marks only count on the list page. Press “Start this lesson again” to go back to it.");
  if (s.kind === "list" && mark.kind === "list") return checkList(t, mark);
  if (s.kind === "field" && mark.kind === "field") return checkField(t, mark, { step: s.field, annotations });
  if (s.kind === "next" && mark.kind === "nextPage") return checkNext(t, mark);
  if (s.kind === "next" && mark.kind === "list" && !l.next) return refuse(t, `The list is already marked. ${l.noNextText}`);
  if (s.kind === "finish") return refuse(t, "Everything is marked. Press “Finish recording”.");
  if (s.kind === "result") return refuse(t, "This lesson is done: use the buttons in this panel.");
  return refuse(t, `Not yet. ${stepText(t, s)}`);
}

/** A click during the walk that did not lead to the list: say why. */
function walkClickHint(t: Tutor, label: RecordedAction["label"], interactive: boolean | undefined): void {
  if (interactive === false) {
    show(t, { tone: "info", text: "That click landed on plain text, not on a link or button, so it does nothing. Recordings ignore clicks like this." });
    return;
  }
  if (!/company filings/i.test(label ?? "")) {
    show(t, { tone: "info", text: `${quote(label)} does not lead to the filings. Look for the “Company filings” tile.` });
  }
}

function onAction(t: Tutor, action: RecordedAction): void {
  if (t.restarting || action.step.type !== "click") return;
  const s = step(t);
  if (s.kind === "walk") {
    walkClickHint(t, action.label, action.step.interactive);
    return;
  }
  if (s.kind === "result") return;
  show(t, {
    tone: "info",
    text:
      "That click was recorded as part of the route, because the toolbar is in Record mode. To mark something, press a “Mark …” button first. " +
      "If the page changed, press “Start this lesson again”.",
  });
}

/** Replays the finished Recording on its own, reporting progress to the panel. */
function checkLessonRecording(t: Tutor, recording: Recording): Promise<ReplaySummary> {
  const busy = (text: string) => show(t, { tone: "busy", text: `Checking: the crawler is replaying your recording on its own.\n${text}` });
  busy("Starting…");
  let last = "";
  const folder = openRecordingFolder(join(t.opts.outDir, "lessons", lesson(t).id));
  folder.saveRecording(recording);
  return runUnattendedTest(folder, {
    ...(t.opts.channel ? { channel: t.opts.channel } : {}),
    maxItems: 1_000,
    onProgress: ({ page, items }) => {
      const text = `Page ${page} · ${items} ${items === 1 ? singular(lesson(t).noun) : lesson(t).noun} found`;
      if (text !== last) busy((last = text));
    },
  });
}

async function onFinish(t: Tutor, recording: Recording): Promise<string | undefined> {
  const s = step(t);
  if (s.kind === "result") return "This lesson is done: use the buttons in the tutorial panel.";
  if (s.kind !== "finish") return refuse(t, `Not finished yet. ${stepText(t, s)}`);
  const check = await checkLessonRecording(t, recording);
  t.result = resultView(t, check, recording);
  if (t.result.passed) t.completed.add(lesson(t).id);
  t.stepIndex = t.steps.length - 1;
  show(t);
  return undefined;
}

function onButton(t: Tutor, id: string): void {
  const s = step(t);
  if (id === "retry") {
    void restartLesson(t, t.lessonIndex, { tone: "info", text: "Lesson restarted." });
    return;
  }
  if (id === "no-next" && s.kind === "next" && !lesson(t).next) {
    advance(t, "Right: nothing to mark. The crawler reads this one page and stops.");
    return;
  }
  if (id === "next-lesson" && s.kind === "result" && t.result?.passed && t.lessonIndex + 1 < t.lessons.length) {
    void restartLesson(t, t.lessonIndex + 1);
    return;
  }
  if (id === "finish-tutorial") void sessionOf(t).stop();
}

function coachFor(t: Tutor): Coach {
  return {
    onMark: (mark, annotations) => onMark(t, mark, annotations),
    onAction: (action) => onAction(t, action),
    onFinish: (recording) => onFinish(t, recording),
    onButton: (id) => onButton(t, id),
  };
}

// ── The result panel ──────────────────────────────────────────────────────

function resultButtons(t: Tutor, passed: boolean): NonNullable<CoachView["buttons"]> {
  const last = t.lessonIndex + 1 >= t.lessons.length;
  const retry = { id: "retry", label: "Do this lesson again" };
  if (!passed) return [retry];
  return [last ? { id: "finish-tutorial", label: "Finish tutorial", primary: true } : { id: "next-lesson", label: "Next lesson", primary: true }, retry];
}

function passedFeedback(t: Tutor, v: CoachView, shown: { check: ReplaySummary; columns: string[] }): void {
  const l = lesson(t);
  v.feedback = { tone: "ok", text: `✓ All ${l.expected.items} ${l.noun}, and your 2 marked ${l.noun} match what you marked.` };
  v.table = { columns: shown.columns, rows: shown.check.items.slice(0, 5).map((r) => shown.columns.map((c) => r[c] ?? null)) };
  v.bullets = l.recap;
}

function failedFeedback(t: Tutor, v: CoachView, check: ReplaySummary): void {
  const l = lesson(t);
  const why = check.error
    ? check.error
    : `Expected ${l.expected.items} ${l.noun} on ${pages(l.expected.pages)}. Did a click in Record mode change the page before you marked?`;
  v.feedback = { tone: "error", text: `${why}\nDo the lesson again to fix it.` };
}

function resultView(t: Tutor, check: ReplaySummary, recording: Recording): { view: CoachView; passed: boolean } {
  const l = lesson(t);
  const n = check.items.length;
  const passed = check.ok && n === l.expected.items && check.pages === l.expected.pages;
  const v: CoachView = {
    title: `Tutorial · Lesson ${t.lessonIndex + 1} of ${t.lessons.length}: result`,
    progress: passed ? "Lesson complete" : "Not quite",
    text: `The crawler replayed your recording on its own and found ${n} ${l.noun} on ${pages(check.pages)}.`,
    buttons: resultButtons(t, passed),
    point: { center: true },
  };
  if (passed) passedFeedback(t, v, { check, columns: recording.annotations.fields.map((f) => f.field) });
  else failedFeedback(t, v, check);
  return { view: v, passed };
}

// ── Starting ──────────────────────────────────────────────────────────────

function recordingOptions(t: Tutor, coach: Coach): Parameters<typeof startRecording>[0] {
  const startOpts: Parameters<typeof startRecording>[0] = {
    url: lessonUrl(t, lesson(t).startPath),
    outDir: t.opts.outDir,
    headless: t.opts.headless ?? false,
    coach,
    schema: "filings",
  };
  if (t.opts.channel) startOpts.channel = t.opts.channel;
  if (t.opts.openToolbarForTests) startOpts.openToolbarForTests = true;
  return startOpts;
}

// Reaching the list ends the walk; leaving the lesson's pages (e.g. opening a PDF) restarts the lesson.
function onTutorialNavigation(t: Tutor, frame: Frame): void {
  if (t.restarting || frame !== sessionOf(t).page.mainFrame()) return;
  const path = pathOf(frame.url());
  const l = lesson(t);
  if (step(t).kind === "walk" && path === l.listPath) {
    advance(t, l.walk!.done);
    return;
  }
  if (!path || path === l.startPath || path === l.listPath) return;
  setTimeout(() => {
    void restartLesson(t, t.lessonIndex, {
      tone: "error",
      text: "That click opened a different page, so the lesson started again. Clicks in Record mode are followed like a normal browser: to mark something, press a “Mark …” button in the toolbar first.",
    });
  }, 0);
}

export async function startTutorial(opts: TutorialOptions): Promise<TutorialHandle> {
  const all = lessons();
  const li = opts.startLesson ?? 0;
  const t: Tutor = {
    opts,
    lessons: all,
    lessonIndex: li,
    steps: stepsFor(all[li]!),
    stepIndex: 0,
    feedback: undefined,
    result: null,
    restarting: false,
    completed: new Set(),
  };
  const session = await startRecording(recordingOptions(t, coachFor(t)));
  t.session = session;

  session.page.on("framenavigated", (frame) => onTutorialNavigation(t, frame));

  show(t);

  const done = session.finished.then(({ dir }) => {
    return { completed: all.filter((l) => t.completed.has(l.id)).map((l) => l.id), total: all.length, dir };
  });

  return { page: session.page, done, focus: () => session.focus(), position: () => ({ lesson: lesson(t).id, step: step(t).kind }) };
}
