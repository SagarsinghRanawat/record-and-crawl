/** Which browser the computer already has. Playwright knows these places too, but only tells by failing to launch. */
import { existsSync } from "node:fs";
import { join } from "node:path";

type InstalledChannel = "chrome" | "msedge";
/** Chrome first: Recordings are made and tested with it. */
const PREFERRED: readonly InstalledChannel[] = ["chrome", "msedge"];

const MAC: Record<InstalledChannel, string> = {
  chrome: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  msedge: "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
};
const LINUX: Record<InstalledChannel, string> = { chrome: "/opt/google/chrome/chrome", msedge: "/opt/microsoft/msedge/msedge" };
const WINDOWS: Record<InstalledChannel, string> = {
  chrome: join("Google", "Chrome", "Application", "chrome.exe"),
  msedge: join("Microsoft", "Edge", "Application", "msedge.exe"),
};

export interface Computer {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  has(file: string): boolean;
}

function placesOf(channel: InstalledChannel, { platform, env }: Computer): string[] {
  if (platform === "darwin") return [MAC[channel]];
  if (platform !== "win32") return [LINUX[channel]];
  const roots = [env.LOCALAPPDATA, env.PROGRAMFILES, env["PROGRAMFILES(X86)"]].filter((root) => root !== undefined);
  return roots.map((root) => join(root, WINDOWS[channel]));
}

/** Chrome, else Edge; Chrome when neither is found, so the message says to install that. */
export function installedChannel(computer: Computer = { platform: process.platform, env: process.env, has: existsSync }): InstalledChannel {
  return PREFERRED.find((channel) => placesOf(channel, computer).some((file) => computer.has(file))) ?? "chrome";
}
