import { describe, expect, it } from "vitest";
import { messageProblem, messageState, startedBy } from "../src/lib/deviceMessages";
import type { DeviceMessageStatus } from "../src/lib/types";

const counts = { rescan: 0, ignored: 0, unknown: 0, dropped: 0 };
const status = (trap: DeviceMessageStatus["listeners"]["trap"]): DeviceMessageStatus => ({ listeners: { trap, syslog: { state: "open", port: 1514, error: "" } }, counts: { trap: counts, syslog: counts }, scans: 0, lastUnknown: "" });

describe("device messages in words", () => {
  it("says what a port does", () => {
    expect(messageState({ state: "open", port: 1162, error: "" })).toBe("UDP 1162");
    expect(messageState({ state: "off", port: 0, error: "" })).toBe("Off");
    expect(messageState({ state: "failed", port: 162, error: "bind EACCES 0.0.0.0:162" })).toBe("UDP 162 did not open");
  });

  it("says why a port did not open, and what to do", () => {
    expect(messageProblem(status({ state: "open", port: 1162, error: "" }))).toBe("");
    expect(messageProblem(status({ state: "failed", port: 162, error: "bind EACCES 0.0.0.0:162" }))).toBe(
      "NerdPoll cannot listen for SNMP traps on UDP port 162: NerdPoll may not open a port below 1024. Choose a higher one, and send port 162 on to it. It tries again every 30 seconds.",
    );
    expect(messageProblem(status({ state: "failed", port: 1162, error: "bind EADDRINUSE :::1162" }))).toContain("Another program has it.");
  });

  it("says what started a scan", () => {
    expect(startedBy({ trigger: "schedule", requestedBy: "scheduler" })).toBe("Schedule");
    expect(startedBy({ trigger: "manual", requestedBy: "admin" })).toBe("admin");
    expect(startedBy({ trigger: "message", requestedBy: "link" })).toBe("Device message: link");
  });
});
