import { describe, expect, it } from "vitest";
import { channelReader, MESSAGE_MAX_BYTES } from "../src/channel.js";

const token = "t0ken";
const read = channelReader(token);
const navigate = { type: "navigate", url: "http://127.0.0.1/" };

describe("channel message size", () => {
  it("drops a message larger than the limit", () => {
    expect(read({ token, kind: "coach", payload: { button: "ok" } })).toBeDefined();
    expect(read({ token, kind: "coach", payload: { button: "x".repeat(MESSAGE_MAX_BYTES) } })).toBeUndefined();
    expect(read({ token, kind: "action", payload: { step: navigate, url: "http://127.0.0.1/", label: "x".repeat(MESSAGE_MAX_BYTES) } })).toBeUndefined();
  });

  it("leaves a large page snapshot to the snapshot limits, so the action is still recorded", () => {
    const dom = "x".repeat(MESSAGE_MAX_BYTES + 10);
    const msg = read({ token, kind: "action", payload: { step: navigate, url: "http://127.0.0.1/", dom } });
    expect(msg?.kind === "action" && msg.payload.dom).toBe(dom);
  });
});
