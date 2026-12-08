import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { startFixtureSite, type FixtureSite } from "@webcrawler/fixture-site";
import { startRecording } from "../src/index.js";

let site: FixtureSite;
let dir: string;
beforeAll(async () => {
  site = await startFixtureSite();
  dir = mkdtempSync(join(tmpdir(), "wc-synth-"));
});
afterAll(async () => {
  await site.close();
  rmSync(dir, { recursive: true, force: true });
});

// Seen on sgx.com: page scripts fire their own clicks (a second click on the menu link, with no position) and
// change events (dropdowns set on load). Those are not the person's actions: replaying them fails.
it("records only what the person did, not events the page fires itself", async () => {
  const session = await startRecording({ url: `${site.url}/markets`, outDir: dir, headless: true });
  const { page } = session;
  await page.getByTestId("filings-tile").waitFor();
  await page.evaluate(() => {
    document.querySelector("h1")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    const input = document.createElement("input");
    document.body.appendChild(input);
    input.value = "set by script";
    input.dispatchEvent(new Event("change", { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    // A page tampering with the overlay's channel directly: a malformed, unsigned step is dropped, not fatal.
    void (window as unknown as { __wcChannel?: (p: unknown) => Promise<unknown> }).__wcChannel?.({
      kind: "action",
      payload: { step: { type: "click", selectors: [["h1"]], offsetX: Number.NaN, offsetY: "x" }, url: location.href },
    }).catch(() => undefined);
  });
  await page.getByTestId("filings-tile").click(); // a real click
  await page.waitForURL(/\/filings/);
  const { recording } = await session.stop();
  expect(recording.actions.map((a) => a.step.type)).toEqual(["navigate", "click"]);
  expect(recording.actions[1]!.label).toBe("Company filings");
});

// The website being recorded runs its own scripts in the same page as the toolbar. They must not be able to add marks,
// invent actions, finish or stop the Recording, or read what the person marked.
it("ignores messages the page sends to the recorder and keeps the toolbar's state from it", async () => {
  const session = await startRecording({ url: `${site.url}/markets`, outDir: dir, headless: true });
  const { page } = session;
  await page.getByTestId("filings-tile").waitFor();
  const seen = await page.evaluate(async () => {
    const w = window as unknown as Record<string, unknown>;
    const channel = w.__wcChannel as ((m: unknown) => Promise<unknown>) | undefined;
    const call = async (m: unknown) => {
      try {
        return (await channel?.(m)) ?? null;
      } catch {
        return "threw";
      }
    };
    const badField = { id: "x", field: "NOT A KEY", selectors: "nope", rawValue: 5 };
    const answers = [
      // No token, wrong token, malformed: each a kind the toolbar really sends.
      await call({ kind: "mark", payload: { kind: "field", value: badField } }),
      await call({ token: "guess", kind: "mark", payload: { kind: "field", value: badField } }),
      await call({ token: "guess", kind: "action", payload: { step: { type: "keyDown", key: "Enter" }, url: location.href } }),
      await call({ token: "guess", kind: "state", payload: {} }),
      await call({ token: "guess", kind: "finish", payload: {} }),
      await call({ token: "guess", kind: "stop", payload: {} }),
      await call(null),
      await call("finish"),
      await call({ token: 42, kind: ["stop"] }),
    ];
    return {
      answers,
      // The old one-function-per-kind bindings and the start-up configuration are gone from the page.
      oldBindings: ["__wcAction", "__wcMark", "__wcState", "__wcFinish", "__wcStop", "__wcCoach"].filter((k) => k in w),
      config: "__wcConfig" in w,
    };
  });
  expect(seen.answers.every((a) => a === null || a === "threw")).toBe(true);
  expect(seen.oldBindings).toEqual([]);
  expect(seen.config).toBe(false);

  // The toolbar still works for the person: a real click is recorded and the Recording saves.
  await page.getByTestId("filings-tile").click();
  await page.waitForURL(/\/filings/);
  const { recording } = await session.stop();
  expect(recording.status).toBe("aborted");
  expect(recording.actions.map((a) => a.step.type)).toEqual(["navigate", "click"]);
  expect(recording.annotations.fields).toEqual([]);
});
