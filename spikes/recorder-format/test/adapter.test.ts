import { describe, expect, it } from "vitest";
import { parse } from "@puppeteer/replay";
import { exportToRecorder, importFromRecorder } from "../src/index.js";
import { filingsFlow, recording } from "../src/sample-flow.js";


describe("Recorder adapter", () => {
  it("imports a plain DevTools recording", () => {
    const flow = importFromRecorder(recording, { flowId: "f1" });
    expect(flow.flowFormat).toBe("webcrawler.flow/v0");
    expect(flow.version).toBe(1);
    expect(flow.steps).toHaveLength(5);
  });

  it("exports a superset flow that the replay parser accepts", () => {
    const exported = exportToRecorder(filingsFlow());
    expect(() => parse(exported)).not.toThrow();
  });

  it("round-trips a superset flow losslessly through Recorder JSON", () => {
    const flow = filingsFlow();
    const back = importFromRecorder(JSON.parse(JSON.stringify(exportToRecorder(flow))), { flowId: "ignored" });
    // JSON normalisation removes undefined keys the replay parser adds.
    expect(JSON.parse(JSON.stringify(back))).toEqual(JSON.parse(JSON.stringify(flow)));
  });

  it("keeps fingerprint/mode on standard steps through the round trip", () => {
    const back = importFromRecorder(exportToRecorder(filingsFlow()), { flowId: "ignored" });
    expect(back.steps[3]).toMatchObject({ id: "open-filings", mode: "browser", fingerprint: { tag: "a" } });
  });
});
