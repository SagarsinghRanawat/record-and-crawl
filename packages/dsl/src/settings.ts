/**
 * Every `WEBCRAWLER_*` setting, read from the environment in one place. The README lists them all (a test checks).
 */

export interface Settings {
  /** Browser to use: "chromium" (bundled), "chrome", "msedge", … Unset: bundled Chromium, then Chrome, then Edge. */
  browserChannel: string | undefined;
  /** A page snapshot larger than this is skipped (the action is still recorded). */
  snapshotMaxBytes: number;
  /** Once a Recording's snapshots add up to this, further snapshots are skipped. */
  recordingSnapshotsMaxBytes: number;
}

export interface SettingInfo {
  name: string;
  default: string;
  description: string;
}

export const SETTINGS: readonly SettingInfo[] = [
  { name: "WEBCRAWLER_BROWSER_CHANNEL", default: "unset", description: "Browser to use: chromium, chrome or msedge" },
  { name: "WEBCRAWLER_SNAPSHOT_MAX_MB", default: "2", description: "Largest page snapshot kept for one action" },
  { name: "WEBCRAWLER_RECORDING_SNAPSHOTS_MAX_MB", default: "50", description: "Total page snapshots kept for one Recording" },
];

const MB = 1024 * 1024;

type Env = Record<string, string | undefined>;

const text = (env: Env, name: string): string | undefined => {
  const v = env[name]?.trim();
  return v ? v : undefined;
};

function megabytes(env: Env, name: string, fallback: number): number {
  const raw = text(env, name);
  if (raw === undefined) return fallback * MB;
  const n = /^\d*\.?\d+$/.test(raw) ? Number(raw) : NaN;
  if (!(n > 0)) throw new Error(`${name} must be a number of megabytes above 0, such as 2; got "${env[name]}"`);
  return n * MB;
}

/** Reads the settings; an invalid value throws an error that names the setting and the value. */
export function readSettings(env: Env = process.env): Settings {
  return {
    browserChannel: text(env, "WEBCRAWLER_BROWSER_CHANNEL"),
    snapshotMaxBytes: megabytes(env, "WEBCRAWLER_SNAPSHOT_MAX_MB", 2),
    recordingSnapshotsMaxBytes: megabytes(env, "WEBCRAWLER_RECORDING_SNAPSHOTS_MAX_MB", 50),
  };
}
