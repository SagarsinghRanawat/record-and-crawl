import { expect, it } from "vitest";
import { installedChannel } from "../src/installed-browser.js";

const env = { LOCALAPPDATA: "L", PROGRAMFILES: "P", "PROGRAMFILES(X86)": "X" };

it.each(["win32", "darwin", "linux"] as const)("uses Chrome, else Edge, on %s", (platform) => {
  const withBrowsers = (names: RegExp) => installedChannel({ platform, env, has: (file) => names.test(file) });
  expect(withBrowsers(/chrome|edge/i)).toBe("chrome");
  expect(withBrowsers(/edge/i)).toBe("msedge");
  expect(withBrowsers(/^nothing$/)).toBe("chrome");
});
