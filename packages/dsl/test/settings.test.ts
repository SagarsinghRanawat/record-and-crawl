import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { readSettings, SETTINGS } from "../src/index.js";

const MB = 1024 * 1024;

describe("settings from the environment", () => {
  it("uses the defaults when nothing is set", () => {
    expect(readSettings({})).toEqual({ browserChannel: undefined, snapshotMaxBytes: 2 * MB, recordingSnapshotsMaxBytes: 50 * MB });
  });

  it("reads every WEBCRAWLER_ setting", () => {
    const s = readSettings({
      WEBCRAWLER_BROWSER_CHANNEL: "msedge",
      WEBCRAWLER_SNAPSHOT_MAX_MB: "0.5",
      WEBCRAWLER_RECORDING_SNAPSHOTS_MAX_MB: "10",
    });
    expect(s).toEqual({ browserChannel: "msedge", snapshotMaxBytes: 0.5 * MB, recordingSnapshotsMaxBytes: 10 * MB });
  });

  it("treats an empty value as unset", () => {
    expect(readSettings({ WEBCRAWLER_BROWSER_CHANNEL: "", WEBCRAWLER_SNAPSHOT_MAX_MB: " " }).snapshotMaxBytes).toBe(2 * MB);
    expect(readSettings({ WEBCRAWLER_BROWSER_CHANNEL: "" }).browserChannel).toBeUndefined();
  });

  it.each(["abc", "-1", "0", "2MB", "Infinity"])("reports an invalid size %j by name and value", (bad) => {
    expect(() => readSettings({ WEBCRAWLER_SNAPSHOT_MAX_MB: bad })).toThrow(
      `WEBCRAWLER_SNAPSHOT_MAX_MB must be a number of megabytes above 0, such as 2; got "${bad}"`,
    );
  });

  it("lists every setting in the README", () => {
    const readme = readFileSync(new URL("../../../README.md", import.meta.url), "utf8");
    expect(SETTINGS.map((s) => s.name)).toEqual(["WEBCRAWLER_BROWSER_CHANNEL", "WEBCRAWLER_SNAPSHOT_MAX_MB", "WEBCRAWLER_RECORDING_SNAPSHOTS_MAX_MB"]);
    for (const { name } of SETTINGS) expect(readme, name).toContain(`\`${name}\``);
  });
});
