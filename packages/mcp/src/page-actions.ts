/**
 * What an agent can do on a page, with real mouse and keyboard input: the browser reports it as a person's, so the
 * recorder captures it like a person's. Clicks and hovers first let the pointer rest, so a menu that opens under it is
 * noticed.
 */
import { setTimeout as sleep } from "node:timers/promises";
import { assertNever } from "@webcrawler/dsl";
import type { Page } from "playwright";
import { z } from "zod";
import type { PageView, SeenElement } from "./page-view.js";
import { Refusal } from "./refusal.js";

const Reference = z.string().describe("The element's reference in the page outline, such as e12");

export const PageAction = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("click"), ref: Reference }),
  z.object({ kind: z.literal("hover"), ref: Reference }).describe("Rest the pointer on it, for a menu that opens by itself"),
  z
    .object({ kind: z.literal("type"), ref: Reference, text: z.string().max(300), enter: z.boolean().optional().describe("Press Enter after it") })
    .describe("Replace what a text box holds. Not for passwords or payment details."),
  z.object({ kind: z.literal("choose"), ref: Reference, option: z.string() }).describe("Choose an option of a select, by its text"),
  z
    .object({ kind: z.literal("press"), key: z.enum(["Escape", "PageDown", "End"]) })
    .describe("Only while exploring: these keys are not recorded"),
]);
export type PageAction = z.infer<typeof PageAction>;

/** Longer than the recorder waits before it counts the pointer as resting. */
const POINTER_REST_MS = 300;
const KEY_DELAY_MS = 25;
const CHOOSING_KEY = "x";
/** The browser reads letters typed into a drop-down within a second of each other as one word. */
const TYPED_LETTERS_FORGOTTEN_MS = 1_100;
const REACH_TIMEOUT_MS = 5_000;

/** Rests the pointer in the page's corner, away from anything that reacts to it. */
export async function restPointer(page: Page): Promise<void> {
  await page.mouse.move(1, 1);
  await sleep(POINTER_REST_MS);
}

export async function performAction(page: Page, view: PageView, action: PageAction): Promise<void> {
  switch (action.kind) {
    case "hover":
      return reach(page, await view.element(action.ref));
    case "click":
      return click(page, await view.element(action.ref));
    case "type":
      return typeText(page, await view.element(action.ref), action);
    case "choose":
      return choose(page, view, action);
    case "press":
      return page.keyboard.press(action.key);
    default:
      return assertNever(action);
  }
}

/** Moves the pointer onto the element, which fails when something covers it, and lets it rest there. */
async function reach(page: Page, element: SeenElement): Promise<void> {
  try {
    await page.locator(element.selector).hover({ timeout: REACH_TIMEOUT_MS });
  } catch (e) {
    const why = (e as Error).message.includes("intercepts pointer events") ? "something else on the page covers it" : "it cannot be reached";
    throw new Refusal(`The pointer did not get to the ${element.role} ${JSON.stringify(element.text)}: ${why}. Look at the page again.`);
  }
  await sleep(POINTER_REST_MS);
}

async function click(page: Page, element: SeenElement): Promise<void> {
  if (element.isFile) throw new Refusal("This opens a file picker. Uploading files is not supported.");
  await reach(page, element);
  // Not locator.click(): that waits for the page it opens, which may itself be waiting for the person (website-guard.ts).
  await page.mouse.down();
  await page.mouse.up();
}

async function typeText(page: Page, element: SeenElement, { text, enter }: { text: string; enter?: boolean | undefined }): Promise<void> {
  if (element.isSecret) {
    throw new Refusal("This field is for a password, a payment or a one-time code. It is never filled in, by you or in a Workflow.");
  }
  if (element.role !== "text box") throw new Refusal(`This is a ${element.role}, not a text box.`);
  await click(page, element);
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.press("Delete");
  await page.keyboard.type(text, { delay: KEY_DELAY_MS });
  if (enter) await page.keyboard.press("Enter");
}

/**
 * Chooses by typing a letter, as a person can with the drop-down closed: the page gets one real change. Not through the
 * open list: on a Mac that is a menu of the system's own, which Playwright's keys do not reach.
 */
async function choose(page: Page, view: PageView, { ref, option }: { ref: string; option: string }): Promise<void> {
  const element = await view.element(ref, option);
  if (element.role !== "select") throw new Refusal(`This is a ${element.role}, not a select. Click it, then click the option.`);
  if (element.choice === "missing") {
    const whatItHas = `It has no option ${JSON.stringify(option)}. It has: ${JSON.stringify(element.options)}`;
    throw new Refusal(`${whatItHas}. If it may load more when opened, click it, look at the page, then choose.`);
  }
  if (element.choice === "chosen") return;
  const select = page.locator(element.selector);
  await select.blur(); // closes the list if a click opened it: an open list would take the letter
  await select.focus();
  await sleep(TYPED_LETTERS_FORGOTTEN_MS);
  await view.offerOnly(element, option, CHOOSING_KEY);
  await page.keyboard.press(CHOOSING_KEY);
}
