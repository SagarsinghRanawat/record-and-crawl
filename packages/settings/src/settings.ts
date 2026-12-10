/**
 * Every `WEBCRAWLER_*` setting, read from the environment in one place. The README lists them all (a test checks).
 */

export interface Settings {
  /** Browser to use: "chromium" (bundled), "chrome", "msedge", … Unset: bundled Chromium if installed, otherwise Chrome. */
  browserChannel: string | undefined;
  /** A page snapshot larger than this is skipped (the action is still recorded). */
  snapshotMaxBytes: number;
  /** Once a Recording's snapshots add up to this, further snapshots are skipped. */
  recordingSnapshotsMaxBytes: number;
}

/** Each setting's variable name, and its default in megabytes where it is a size. The one place these are written. */
const DEFINITIONS = {
  browserChannel: { name: "WEBCRAWLER_BROWSER_CHANNEL" },
  snapshotMaxMb: { name: "WEBCRAWLER_SNAPSHOT_MAX_MB", defaultMb: 2 },
  recordingSnapshotsMaxMb: { name: "WEBCRAWLER_RECORDING_SNAPSHOTS_MAX_MB", defaultMb: 50 },
} as const;

/** The name of every setting. */
export const SETTING_NAMES: readonly string[] = Object.values(DEFINITIONS).map((d) => d.name);

const MB = 1024 * 1024;

type Env = Record<string, string | undefined>;

const text = (env: Env, name: string): string | undefined => {
  const v = env[name]?.trim();
  return v ? v : undefined;
};

function megabytes(env: Env, { name, defaultMb }: { name: string; defaultMb: number }): number {
  const raw = text(env, name);
  if (raw === undefined) return defaultMb * MB;
  const n = /^\d*\.?\d+$/.test(raw) ? Number(raw) : NaN;
  if (!(n > 0)) throw new Error(`${name} must be a number of megabytes above 0, such as 2; got "${env[name]}"`);
  return n * MB;
}

/** Reads the settings; an invalid value throws an error that names the setting and the value. */
export function readSettings(env: Env = process.env): Settings {
  return {
    browserChannel: text(env, DEFINITIONS.browserChannel.name),
    snapshotMaxBytes: megabytes(env, DEFINITIONS.snapshotMaxMb),
    recordingSnapshotsMaxBytes: megabytes(env, DEFINITIONS.recordingSnapshotsMaxMb),
  };
}
